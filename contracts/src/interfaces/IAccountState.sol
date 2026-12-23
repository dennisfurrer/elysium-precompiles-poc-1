// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

/// The state of a HyperCore account as a contract on Elysium sees it. Today one implementation,
/// `ReportedState`, where a reporter posts it; once EL1Read's reads are switched on and published,
/// an implementation that reads the account from the precompile replaces it with no change to the
/// contracts that use this interface.
interface IAccountState {
    /// Money is in micro-USD (millionths of a dollar).
    struct Snapshot {
        /// Account value: collateral plus unrealized PnL. Can be negative.
        int64 equity;
        /// Sum of |size| * mark over all open positions.
        uint64 notional;
        /// Number of open positions.
        uint32 positions;
        /// HyperCore time the account was read at, unix milliseconds. 0: never reported.
        uint64 asOfMs;
        /// EL1Read's HyperCore height and time (status() at 0xe15) in the block it was recorded.
        uint64 coreHeight;
        uint64 coreTimeMs;
        /// The Elysium block it was recorded in (ArbSys.arbBlockNumber()).
        uint64 elysiumBlock;
    }

    function snapshot(address coreAccount) external view returns (Snapshot memory);
}
