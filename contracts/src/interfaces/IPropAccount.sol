// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {IAccountState} from "./IAccountState.sol";

/// A HyperCore account that only this contract trades. The firm funds the HyperCore account; the
/// trader trades it through `placeOrder`, which checks the firm's rules before it emits an intent;
/// the keeper, the only agent approved on the HyperCore account, submits intents and reports
/// results. Units: money in micro-USD; prices and sizes as HyperEVM's CoreWriter uses them, times
/// 1e8; assets are HyperCore asset ids.
interface IPropAccount {
    enum Status {
        Pending, // waiting for the first fresh snapshot, which sets the start equity
        Active, // the trader can trade
        Closing, // a rule was broken or the firm halted: positions are being closed
        Closed // flat after closing: nothing more happens
    }

    enum Kind {
        None,
        Order,
        Cancel,
        CloseAll
    }

    /// Results the keeper reports.
    /// 0 pending (not reported), 1 resting, 2 filled, 3 rejected, 4 cancelled, 5 done (cancel or close-all carried out)
    struct Rules {
        uint32 maxLeverageX100; // total notional / equity, times 100: 500 = 5x
        uint16 maxDrawdownBps; // equity floor = start equity * (1 - this)
        uint16 dailyLossBps; // equity floor = day start equity * (1 - this)
        uint16 profitTargetBps; // evaluation passes at start * (1 + this); 0 = no evaluation
        uint16 profitShareBps; // trader's share of profit above start equity
        uint64 maxOrderNotional; // micro-USD, per order that adds risk
        uint32 maxCoreAgeMs; // EL1Read status() age limit
        uint32 maxStateAgeMs; // snapshot age limit: status time minus snapshot time
    }

    struct Order {
        Kind kind;
        uint32 asset;
        bool isBuy;
        bool reduceOnly;
        uint8 tif; // 1 Alo, 2 Gtc, 3 Ioc, 4 FrontendMarket
        uint8 result;
        uint64 limitPx; // 1e8
        uint64 sz; // 1e8
        uint64 oid; // HyperCore order id (for Cancel: the order to cancel)
        uint64 filledSz; // 1e8
        uint64 avgPx; // 1e8
        uint64 coreHeight; // EL1Read height when the intent was made
        uint64 elysiumBlock; // when the intent was made
    }

    /// Close-all reasons.
    /// 1 drawdown floor, 2 daily loss floor, 3 halted by the firm

    event OrderIntent(
        uint64 indexed nonce,
        uint32 asset,
        bool isBuy,
        uint64 limitPx,
        uint64 sz,
        bool reduceOnly,
        uint8 tif,
        uint64 coreHeight
    );
    event CancelIntent(uint64 indexed nonce, uint32 asset, uint64 oid);
    event CloseAll(uint64 indexed nonce, uint8 reason, int64 equity, uint64 coreHeight);
    event OrderResult(uint64 indexed nonce, uint8 result, uint64 oid, uint64 filledSz, uint64 avgPx, string note);
    event Activated(int64 startEquity, uint64 coreHeight);
    event DayRolled(uint64 day, int64 dayStartEquity);
    event Passed(int64 equity, uint64 coreHeight);
    event Closed(int64 equity, uint64 coreHeight);
    event PaidOut(address indexed trader, uint256 amount, int64 equity);
    event EscrowWithdrawn(address indexed firm, uint256 amount);

    error NotTrader();
    error NotKeeper();
    error NotFirm();
    error WrongStatus(Status status);
    error AssetNotAllowed(uint32 asset);
    error BadTif(uint8 tif);
    error BadOrder();
    error NotFresh(uint256 coreState, uint256 halted, uint256 coreAgeMs, uint256 stateAgeMs);
    error Breached(int64 equity, int64 floor);
    error OrderTooLarge(uint256 notional, uint256 max);
    error LeverageTooHigh(uint256 notional, int64 equity);
    error UnknownNonce(uint64 nonce);
    error AlreadyReported(uint64 nonce);
    error BadResult(uint8 result);
    error NotFlat(uint64 notional, uint32 positions);
    error NothingOwed();
    error NotPassed();

    // --- roles and configuration
    function firm() external view returns (address);
    function trader() external view returns (address);
    function keeper() external view returns (address);
    function coreAccount() external view returns (address);
    function accountState() external view returns (IAccountState);
    function payoutToken() external view returns (address);
    function rules() external view returns (Rules memory);
    function allowed(uint32 asset) external view returns (bool);
    function allowedAssets() external view returns (uint32[] memory);

    // --- state
    function status() external view returns (Status);
    function startEquity() external view returns (int64);
    function dayStartEquity() external view returns (int64);
    function day() external view returns (uint64);
    function passed() external view returns (bool);
    function paidOut() external view returns (uint256);
    function closeReason() external view returns (uint8);
    /// Number of intents made; nonces run 1..nextNonce-1.
    function nextNonce() external view returns (uint64);
    function order(uint64 nonce) external view returns (Order memory);
    /// Orders [from, to) in one call, for the keeper and the page.
    function orders(uint64 from, uint64 to) external view returns (Order[] memory);
    /// Lowest nonce the keeper has not reported yet.
    function nextUnreported() external view returns (uint64);

    // --- derived views
    function floor() external view returns (int64); // start * (1 - maxDrawdown)
    function dailyFloor() external view returns (int64); // dayStart * (1 - dailyLoss)
    function target() external view returns (int64); // start * (1 + profitTarget), 0 if none
    function owed() external view returns (uint256); // payout the trader could take now, in token units (6 decimals)
    /// Whether the data is fresh enough for orders that add risk, with what was checked.
    function freshness()
        external
        view
        returns (bool fresh, uint256 coreState, uint256 halted, uint256 coreAgeMs, uint256 stateAgeMs, IAccountState.Snapshot memory snap);

    // --- trader
    function placeOrder(uint32 asset, bool isBuy, uint64 limitPx, uint64 sz, bool reduceOnly, uint8 tif)
        external
        returns (uint64 nonce);
    function cancelOrder(uint32 asset, uint64 oid) external returns (uint64 nonce);
    function requestPayout() external returns (uint256 amount);

    // --- anyone
    /// Applies the latest snapshot: activates a Pending account, rolls the day, marks a passed
    /// evaluation, and starts closing when a floor is broken. Only acts on fresh data.
    function sync() external returns (Status);

    // --- keeper
    function reportResult(uint64 nonce, uint8 result, uint64 oid, uint64 filledSz, uint64 avgPx, string calldata note)
        external;
    /// Closing -> Closed, once a fresh snapshot shows no positions.
    function confirmClosed() external;

    // --- firm
    function halt() external;
    /// Firm takes back payout escrow, only once Closed.
    function withdrawEscrow(uint256 amount) external;
}
