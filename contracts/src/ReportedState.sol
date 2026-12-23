// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {IReportedState} from "./interfaces/IReportedState.sol";
import {IEL1Status, IArbSys} from "./interfaces/IEL1Status.sol";

/// Account snapshots posted by reporters. Each one is stored with EL1Read's status() height and
/// time and the Elysium block it was recorded in.
contract ReportedState is IReportedState {
    IEL1Status internal constant EL1 = IEL1Status(address(0xe15));
    IArbSys internal constant ARB_SYS = IArbSys(address(0x64));

    /// Allowed distance of asOfMs ahead of the block time, in milliseconds.
    uint256 internal constant FUTURE_SLACK_MS = 5000;

    address public immutable owner;
    mapping(address => bool) public reporters;
    mapping(address => Snapshot) internal _snapshots;

    // forge-lint: disable-next-item(missing-zero-check)
    constructor(address owner_) {
        owner = owner_;
    }

    function setReporter(address who, bool allowed) external {
        if (msg.sender != owner) revert NotOwner();
        reporters[who] = allowed;
        emit ReporterSet(who, allowed);
    }

    function report(address coreAccount, int64 equity, uint64 notional, uint32 positions, uint64 asOfMs) external {
        if (!reporters[msg.sender]) revert NotReporter();
        uint256 nowMs = block.timestamp * 1000;
        // The block time is the intended reference here.
        // forge-lint: disable-next-line(block-timestamp)
        if (asOfMs > nowMs + FUTURE_SLACK_MS) revert FromTheFuture(asOfMs, nowMs);
        Snapshot storage s = _snapshots[coreAccount];
        uint64 last = s.asOfMs;
        if (asOfMs < last) revert Older(asOfMs, last);

        // forge-lint: disable-next-line(unused-return)
        (,,, uint256 height, uint256 timeMs,,,) = EL1.status();
        uint64 coreHeight = _u64(height);
        uint64 coreTimeMs = _u64(timeMs);

        s.equity = equity;
        s.notional = notional;
        s.positions = positions;
        s.asOfMs = asOfMs;
        s.coreHeight = coreHeight;
        s.coreTimeMs = coreTimeMs;
        s.elysiumBlock = _u64(ARB_SYS.arbBlockNumber());

        emit Reported(coreAccount, equity, notional, positions, asOfMs, coreHeight, coreTimeMs);
    }

    function snapshot(address coreAccount) external view returns (Snapshot memory) {
        return _snapshots[coreAccount];
    }

    /// Values above uint64 are stored as the uint64 maximum.
    function _u64(uint256 x) internal pure returns (uint64) {
        // forge-lint: disable-next-line(unsafe-typecast)
        return x > type(uint64).max ? type(uint64).max : uint64(x);
    }
}
