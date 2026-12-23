// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Script, console} from "forge-std/Script.sol";
import {TestUSDC} from "../src/TestUSDC.sol";
import {ReportedState} from "../src/ReportedState.sol";
import {PropFirm} from "../src/PropFirm.sol";

/// Deploys TestUSDC, ReportedState and PropFirm, and writes their addresses to a JSON file.
///
/// Env:
///   PRIVATE_KEY       deployer key; the deployer is the firm and the ReportedState owner
///   KEEPER            keeper and reporter address (default: the deployer)
///   DEPLOYMENTS_FILE  output path (default: ./deployments/elysium-testnet.json)
///
/// forge script script/Deploy.s.sol --rpc-url https://testnet-rpc.elysium.kinetiq.xyz --broadcast
contract Deploy is Script {
    address internal constant ARB_SYS = address(0x64);

    function run() external {
        uint256 pk = vm.envUint("PRIVATE_KEY");
        address deployer = vm.addr(pk);
        address keeper = vm.envOr("KEEPER", deployer);
        string memory path = vm.envOr("DEPLOYMENTS_FILE", string("./deployments/elysium-testnet.json"));

        // Read before deploying, so the recorded block is at or before the deployment.
        uint256 elysiumBlock = _elysiumBlock();

        vm.startBroadcast(pk);
        TestUSDC token = new TestUSDC();
        ReportedState state = new ReportedState(deployer);
        state.setReporter(keeper, true);
        PropFirm firm = new PropFirm(deployer, keeper, state, address(token));
        vm.stopBroadcast();

        string memory key = "deployment";
        vm.serializeUint(key, "chainId", block.chainid);
        vm.serializeUint(key, "elysiumBlock", elysiumBlock);
        vm.serializeAddress(key, "deployer", deployer);
        vm.serializeAddress(key, "firm", deployer);
        vm.serializeAddress(key, "keeper", keeper);
        vm.serializeAddress(key, "testUSDC", address(token));
        vm.serializeAddress(key, "reportedState", address(state));
        string memory json = vm.serializeAddress(key, "propFirm", address(firm));

        vm.createDir("./deployments", true);
        vm.writeJson(json, path);

        console.log("chainId      ", block.chainid);
        console.log("elysiumBlock ", elysiumBlock);
        console.log("firm         ", deployer);
        console.log("keeper       ", keeper);
        console.log("TestUSDC     ", address(token));
        console.log("ReportedState", address(state));
        console.log("PropFirm     ", address(firm));
        console.log("written to   ", path);
    }

    /// Elysium's own block number. ArbSys answers it on chain, but the local script EVM has no
    /// Nitro precompiles, so this falls back to eth_blockNumber (on Nitro that is the chain's own
    /// block), and to block.number when there is no RPC (a plain local dry run).
    function _elysiumBlock() internal returns (uint256) {
        if (ARB_SYS.code.length > 0) {
            (bool ok, bytes memory ret) = ARB_SYS.staticcall(abi.encodeWithSignature("arbBlockNumber()"));
            if (ok && ret.length == 32) return abi.decode(ret, (uint256));
        }
        try vm.rpc("eth_blockNumber", "[]") returns (bytes memory data) {
            return _toUint(data);
        } catch {
            return block.number;
        }
    }

    function _toUint(bytes memory b) internal pure returns (uint256 v) {
        for (uint256 i = 0; i < b.length; i++) {
            v = (v << 8) | uint8(b[i]);
        }
    }
}
