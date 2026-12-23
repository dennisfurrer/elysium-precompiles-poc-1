// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {IAccountState} from "./IAccountState.sol";

/// IAccountState posted by a reporter (the keeper) until EL1Read's account reads are switched on.
/// Each report is recorded with EL1Read's status() height and time and the Elysium block.
interface IReportedState is IAccountState {
    event Reported(
        address indexed coreAccount,
        int64 equity,
        uint64 notional,
        uint32 positions,
        uint64 asOfMs,
        uint64 coreHeight,
        uint64 coreTimeMs
    );
    event ReporterSet(address indexed reporter, bool allowed);

    error NotReporter();
    error NotOwner();
    error FromTheFuture(uint64 asOfMs, uint256 nowMs);
    error Older(uint64 asOfMs, uint64 lastAsOfMs);

    function owner() external view returns (address);
    function reporters(address who) external view returns (bool);
    function setReporter(address who, bool allowed) external;
    function report(address coreAccount, int64 equity, uint64 notional, uint32 positions, uint64 asOfMs) external;
}
