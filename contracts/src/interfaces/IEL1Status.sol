// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

/// `status()` of EL1Read's status precompile at 0x...0e15 on Elysium testnet. Kinetiq has not
/// published this interface: it was read from the chain (df-elysium-core 1.2), and the names
/// describe what each word was seen to do. `state` is 0 while the HyperCore data is current;
/// `ageMs` is the block's time minus the HyperCore block's time.
interface IEL1Status {
    function status()
        external
        view
        returns (
            uint256 state,
            uint256 halted,
            uint256 changedAt,
            uint256 height,
            uint256 timeMs,
            uint256 blocksSinceUpdate,
            uint256 ageMs,
            uint256 last
        );
}

/// On Nitro, `block.number` is the parent chain's block; ArbSys answers Elysium's own.
interface IArbSys {
    function arbBlockNumber() external view returns (uint256);
}
