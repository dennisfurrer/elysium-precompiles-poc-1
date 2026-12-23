// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {IPropAccount} from "./interfaces/IPropAccount.sol";
import {IAccountState} from "./interfaces/IAccountState.sol";
import {IEL1Status, IArbSys} from "./interfaces/IEL1Status.sol";
import {SafeTransfer} from "./SafeTransfer.sol";

/// A HyperCore account traded only through this contract. See SPEC.md, section PropAccount.
contract PropAccount is IPropAccount {
    IEL1Status internal constant EL1 = IEL1Status(address(0xe15));
    IArbSys internal constant ARB_SYS = IArbSys(address(0x64));

    uint256 internal constant BPS = 10_000;
    int256 internal constant BPS_I = 10_000;
    uint64 internal constant DAY_MS = 86_400_000;

    // Results.
    uint8 internal constant RESTING = 1;
    uint8 internal constant FILLED = 2;
    uint8 internal constant REJECTED = 3;
    uint8 internal constant CANCELLED = 4;
    uint8 internal constant DONE = 5;

    // Close reasons.
    uint8 internal constant REASON_DRAWDOWN = 1;
    uint8 internal constant REASON_DAILY = 2;
    uint8 internal constant REASON_HALT = 3;

    /// What freshness() checked, plus the EL1Read height for events and orders.
    struct Check {
        bool fresh;
        uint256 coreState;
        uint256 halted;
        uint256 coreAgeMs;
        uint256 stateAgeMs;
        uint256 height;
        IAccountState.Snapshot snap;
    }

    // --- roles and configuration
    address public immutable firm;
    address public immutable trader;
    address public immutable keeper;
    address public immutable coreAccount;
    IAccountState public immutable accountState;
    address public immutable payoutToken;

    uint32 internal immutable _maxLeverageX100;
    uint16 internal immutable _maxDrawdownBps;
    uint16 internal immutable _dailyLossBps;
    uint16 internal immutable _profitTargetBps;
    uint16 internal immutable _profitShareBps;
    uint64 internal immutable _maxOrderNotional;
    uint32 internal immutable _maxCoreAgeMs;
    uint32 internal immutable _maxStateAgeMs;

    mapping(uint32 => bool) public allowed;
    uint32[] internal _assets;

    // --- state
    Status public status;
    int64 public startEquity;
    int64 public dayStartEquity;
    uint64 public day;
    bool public passed;
    uint8 public closeReason;
    uint64 public nextNonce = 1;
    uint64 public nextUnreported = 1;
    uint256 public paidOut;
    mapping(uint64 => Order) internal _orders;

    // Addresses are set by PropFirm; a zero address only makes the account unusable.
    // forge-lint: disable-next-item(missing-zero-check)
    constructor(
        address firm_,
        address trader_,
        address keeper_,
        address coreAccount_,
        IAccountState state_,
        address payoutToken_,
        Rules memory rules_,
        uint32[] memory assets_
    ) {
        firm = firm_;
        trader = trader_;
        keeper = keeper_;
        coreAccount = coreAccount_;
        accountState = state_;
        payoutToken = payoutToken_;

        _maxLeverageX100 = rules_.maxLeverageX100;
        _maxDrawdownBps = rules_.maxDrawdownBps;
        _dailyLossBps = rules_.dailyLossBps;
        _profitTargetBps = rules_.profitTargetBps;
        _profitShareBps = rules_.profitShareBps;
        _maxOrderNotional = rules_.maxOrderNotional;
        _maxCoreAgeMs = rules_.maxCoreAgeMs;
        _maxStateAgeMs = rules_.maxStateAgeMs;

        for (uint256 i = 0; i < assets_.length; i++) {
            uint32 a = assets_[i];
            if (!allowed[a]) {
                allowed[a] = true;
                _assets.push(a);
            }
        }
    }

    // --- modifiers

    modifier onlyTrader() {
        if (msg.sender != trader) revert NotTrader();
        _;
    }

    modifier onlyKeeper() {
        if (msg.sender != keeper) revert NotKeeper();
        _;
    }

    modifier onlyFirm() {
        if (msg.sender != firm) revert NotFirm();
        _;
    }

    // --- configuration views

    function rules() external view returns (Rules memory) {
        return Rules({
            maxLeverageX100: _maxLeverageX100,
            maxDrawdownBps: _maxDrawdownBps,
            dailyLossBps: _dailyLossBps,
            profitTargetBps: _profitTargetBps,
            profitShareBps: _profitShareBps,
            maxOrderNotional: _maxOrderNotional,
            maxCoreAgeMs: _maxCoreAgeMs,
            maxStateAgeMs: _maxStateAgeMs
        });
    }

    function allowedAssets() external view returns (uint32[] memory) {
        return _assets;
    }

    // --- order views

    function order(uint64 nonce) external view returns (Order memory) {
        return _orders[nonce];
    }

    /// Orders [from, to). `to` is cut at nextNonce and nonce 0 is skipped.
    function orders(uint64 from, uint64 to) external view returns (Order[] memory list) {
        if (to > nextNonce) to = nextNonce;
        if (from == 0) from = 1;
        if (from >= to) return new Order[](0);
        list = new Order[](to - from);
        for (uint64 n = from; n < to; n++) {
            list[n - from] = _orders[n];
        }
    }

    // --- derived views

    function floor() public view returns (int64) {
        return _scale(startEquity, BPS_I - _signed(_maxDrawdownBps));
    }

    function dailyFloor() public view returns (int64) {
        return _scale(dayStartEquity, BPS_I - _signed(_dailyLossBps));
    }

    function target() public view returns (int64) {
        if (_profitTargetBps == 0) return 0;
        return _scale(startEquity, BPS_I + _signed(_profitTargetBps));
    }

    function owed() external view returns (uint256) {
        if (status != Status.Active) return 0;
        if (_profitTargetBps != 0 && !passed) return 0;
        return _owed(accountState.snapshot(coreAccount).equity);
    }

    function freshness()
        external
        view
        returns (
            bool fresh,
            uint256 coreState,
            uint256 halted,
            uint256 coreAgeMs,
            uint256 stateAgeMs,
            IAccountState.Snapshot memory snap
        )
    {
        Check memory c = _check();
        return (c.fresh, c.coreState, c.halted, c.coreAgeMs, c.stateAgeMs, c.snap);
    }

    // --- trader

    function placeOrder(uint32 asset, bool isBuy, uint64 limitPx, uint64 sz, bool reduceOnly, uint8 tif)
        external
        onlyTrader
        returns (uint64 nonce)
    {
        if (status != Status.Active) revert WrongStatus(status);
        if (tif < 1 || tif > 4) revert BadTif(tif);
        if (sz == 0 || limitPx == 0) revert BadOrder();

        uint256 height;
        if (reduceOnly) {
            // Exits skip the asset, freshness and risk checks.
            height = _coreHeight();
        } else {
            if (!allowed[asset]) revert AssetNotAllowed(asset);
            Check memory c = _check();
            _requireFresh(c);
            height = c.height;

            int64 equity = c.snap.equity;
            int64 f = floor();
            if (equity <= f) revert Breached(equity, f);
            f = dailyFloor();
            if (equity <= f) revert Breached(equity, f);

            uint256 notional = uint256(limitPx) * uint256(sz) / 1e10;
            if (notional > _maxOrderNotional) revert OrderTooLarge(notional, _maxOrderNotional);

            uint256 total = uint256(c.snap.notional) + notional;
            // equity > 0 is checked first, so the cast to uint256 is safe.
            // forge-lint: disable-next-line(unsafe-typecast)
            if (equity <= 0 || total * 100 > uint256(int256(equity)) * _maxLeverageX100) {
                revert LeverageTooHigh(total, equity);
            }
        }

        nonce = _newNonce();
        _orders[nonce] = Order({
            kind: Kind.Order,
            asset: asset,
            isBuy: isBuy,
            reduceOnly: reduceOnly,
            tif: tif,
            result: 0,
            limitPx: limitPx,
            sz: sz,
            oid: 0,
            filledSz: 0,
            avgPx: 0,
            coreHeight: _u64(height),
            elysiumBlock: _elysiumBlock()
        });
        emit OrderIntent(nonce, asset, isBuy, limitPx, sz, reduceOnly, tif, _u64(height));
    }

    function cancelOrder(uint32 asset, uint64 oid) external onlyTrader returns (uint64 nonce) {
        if (status != Status.Active) revert WrongStatus(status);
        nonce = _newNonce();
        Order storage o = _orders[nonce];
        o.kind = Kind.Cancel;
        o.asset = asset;
        o.oid = oid;
        o.coreHeight = _u64(_coreHeight());
        o.elysiumBlock = _elysiumBlock();
        emit CancelIntent(nonce, asset, oid);
    }

    function requestPayout() external onlyTrader returns (uint256 amount) {
        if (status != Status.Active) revert WrongStatus(status);
        Check memory c = _check();
        _requireFresh(c);
        if (c.snap.positions != 0) revert NotFlat(c.snap.notional, c.snap.positions);
        if (_profitTargetBps != 0 && !passed) revert NotPassed();
        amount = _owed(c.snap.equity);
        if (amount == 0) revert NothingOwed();

        paidOut += amount;
        emit PaidOut(trader, amount, c.snap.equity);
        SafeTransfer.safeTransfer(payoutToken, trader, amount);
    }

    // --- anyone

    function sync() external returns (Status) {
        Status s = status;
        if (s != Status.Pending && s != Status.Active) return s;
        Check memory c = _check();
        if (!c.fresh) return s;

        int64 equity = c.snap.equity;
        uint64 snapDay = c.snap.asOfMs / DAY_MS;
        uint64 height = _u64(c.height);

        if (s == Status.Pending) {
            if (equity <= 0) return s;
            startEquity = equity;
            dayStartEquity = equity;
            day = snapDay;
            status = Status.Active;
            emit Activated(equity, height);
        }

        // Floors first, against the day the loss happened in: a loss through yesterday's daily
        // floor that is first seen after midnight still closes the account.
        if (equity <= floor()) {
            _startClose(REASON_DRAWDOWN, equity, height);
            return status;
        }
        if (equity <= dailyFloor()) {
            _startClose(REASON_DAILY, equity, height);
            return status;
        }

        if (snapDay > day) {
            day = snapDay;
            dayStartEquity = equity;
            emit DayRolled(snapDay, equity);
        }

        if (_profitTargetBps > 0 && !passed && equity >= target()) {
            passed = true;
            emit Passed(equity, height);
        }
        return status;
    }

    // --- keeper

    function reportResult(uint64 nonce, uint8 result, uint64 oid, uint64 filledSz, uint64 avgPx, string calldata note)
        external
        onlyKeeper
    {
        uint64 next = nextNonce;
        if (nonce == 0 || nonce >= next) revert UnknownNonce(nonce);
        if (result == 0 || result > DONE) revert BadResult(result);

        Order storage o = _orders[nonce];
        Kind kind = o.kind;
        if (kind == Kind.Order) {
            if (result == DONE) revert BadResult(result);
        } else if (result != DONE && result != REJECTED) {
            revert BadResult(result);
        }
        if (o.result > RESTING) revert AlreadyReported(nonce);

        o.result = result;
        // A Cancel keeps the id of the order it cancels. Otherwise a zero oid keeps the stored one,
        // so a final report without an id does not erase the id from the resting report.
        if (kind != Kind.Cancel && oid != 0) o.oid = oid;
        o.filledSz = filledSz;
        o.avgPx = avgPx;
        emit OrderResult(nonce, result, oid, filledSz, avgPx, note);

        uint64 n = nextUnreported;
        if (nonce == n) {
            while (n < next && _orders[n].result != 0) {
                n++;
            }
            nextUnreported = n;
        }
    }

    function confirmClosed() external onlyKeeper {
        if (status != Status.Closing) revert WrongStatus(status);
        Check memory c = _check();
        _requireFresh(c);
        if (c.snap.positions != 0 || c.snap.notional != 0) revert NotFlat(c.snap.notional, c.snap.positions);
        status = Status.Closed;
        emit Closed(c.snap.equity, _u64(c.height));
    }

    // --- firm

    function halt() external onlyFirm {
        Status s = status;
        if (s != Status.Active && s != Status.Pending) revert WrongStatus(s);
        Check memory c = _check();
        _startClose(REASON_HALT, c.snap.equity, _u64(c.height));
    }

    function withdrawEscrow(uint256 amount) external onlyFirm {
        if (status != Status.Closed) revert WrongStatus(status);
        emit EscrowWithdrawn(firm, amount);
        SafeTransfer.safeTransfer(payoutToken, firm, amount);
    }

    // --- internal

    function _check() internal view returns (Check memory c) {
        // forge-lint: disable-next-line(unused-return)
        (uint256 coreState, uint256 halted,, uint256 height, uint256 timeMs,, uint256 ageMs,) = EL1.status();
        IAccountState.Snapshot memory snap = accountState.snapshot(coreAccount);
        uint256 stateAgeMs = timeMs > snap.asOfMs ? timeMs - snap.asOfMs : 0;
        c.fresh = coreState == 0 && halted == 0 && ageMs <= _maxCoreAgeMs && snap.asOfMs != 0
            && stateAgeMs <= _maxStateAgeMs;
        c.coreState = coreState;
        c.halted = halted;
        c.coreAgeMs = ageMs;
        c.stateAgeMs = stateAgeMs;
        c.height = height;
        c.snap = snap;
    }

    function _requireFresh(Check memory c) internal pure {
        if (!c.fresh) revert NotFresh(c.coreState, c.halted, c.coreAgeMs, c.stateAgeMs);
    }

    function _coreHeight() internal view returns (uint256 height) {
        // forge-lint: disable-next-line(unused-return)
        (,,, height,,,,) = EL1.status();
    }

    function _elysiumBlock() internal view returns (uint64) {
        return _u64(ARB_SYS.arbBlockNumber());
    }

    function _newNonce() internal returns (uint64 nonce) {
        nonce = nextNonce;
        nextNonce = nonce + 1;
    }

    /// Moves to Closing and stores a CloseAll intent for the keeper.
    function _startClose(uint8 reason, int64 equity, uint64 height) internal {
        status = Status.Closing;
        closeReason = reason;
        uint64 nonce = _newNonce();
        Order storage o = _orders[nonce];
        o.kind = Kind.CloseAll;
        o.coreHeight = height;
        o.elysiumBlock = _elysiumBlock();
        emit CloseAll(nonce, reason, equity, height);
    }

    /// Trader's share of profit above start, less what was paid, capped at the escrow balance.
    function _owed(int64 equity) internal view returns (uint256) {
        int256 profit = int256(equity) - int256(startEquity);
        if (profit <= 0) return 0;
        // profit > 0 here, so the cast is safe.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint256 share = uint256(profit) * _profitShareBps / BPS;
        uint256 paid = paidOut;
        if (share <= paid) return 0;
        uint256 amount = share - paid;
        uint256 balance = SafeTransfer.balanceOf(payoutToken, address(this));
        return amount < balance ? amount : balance;
    }

    function _signed(uint16 x) internal pure returns (int256) {
        // A uint16 always fits in int256.
        // forge-lint: disable-next-line(unsafe-typecast)
        return int256(uint256(x));
    }

    /// value * factorBps / 10000, clamped to the int64 range.
    function _scale(int64 value, int256 factorBps) internal pure returns (int64) {
        int256 r = int256(value) * factorBps / BPS_I;
        if (r > type(int64).max) return type(int64).max;
        if (r < type(int64).min) return type(int64).min;
        // r is inside the int64 range here.
        // forge-lint: disable-next-line(unsafe-typecast)
        return int64(r);
    }

    /// Values above uint64 are stored as the uint64 maximum.
    function _u64(uint256 x) internal pure returns (uint64) {
        // forge-lint: disable-next-line(unsafe-typecast)
        return x > type(uint64).max ? type(uint64).max : uint64(x);
    }
}
