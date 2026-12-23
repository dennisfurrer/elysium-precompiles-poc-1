// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Script, console} from "forge-std/Script.sol";
import {PropFirm} from "../src/PropFirm.sol";
import {IPropAccount} from "../src/interfaces/IPropAccount.sol";

/// Creates a PropAccount on an existing PropFirm.
///
/// Env (required):
///   PRIVATE_KEY   the firm's key
///   FIRM          PropFirm address
///   TRADER        trader address
///   CORE_ACCOUNT  HyperCore account the PropAccount trades
/// Env (optional, defaults in brackets):
///   MAX_LEVERAGE_X100 [500]  MAX_DRAWDOWN_BPS [1000]  DAILY_LOSS_BPS [500]
///   PROFIT_TARGET_BPS [800]  PROFIT_SHARE_BPS [8000]  MAX_ORDER_NOTIONAL [50000e6, micro-USD]
///   MAX_CORE_AGE_MS [2000]   MAX_STATE_AGE_MS [10000]
///   ASSETS ["0,1,5"]         comma-separated HyperCore asset ids
contract CreateAccount is Script {
    error OutOfRange(string name, uint256 value);

    function run() external {
        uint256 pk = vm.envUint("PRIVATE_KEY");
        PropFirm firm = PropFirm(vm.envAddress("FIRM"));
        address trader = vm.envAddress("TRADER");
        address coreAccount = vm.envAddress("CORE_ACCOUNT");

        IPropAccount.Rules memory rules = IPropAccount.Rules({
            maxLeverageX100: uint32(_env("MAX_LEVERAGE_X100", 500, type(uint32).max)),
            maxDrawdownBps: uint16(_env("MAX_DRAWDOWN_BPS", 1000, type(uint16).max)),
            dailyLossBps: uint16(_env("DAILY_LOSS_BPS", 500, type(uint16).max)),
            profitTargetBps: uint16(_env("PROFIT_TARGET_BPS", 800, type(uint16).max)),
            profitShareBps: uint16(_env("PROFIT_SHARE_BPS", 8000, 10_000)),
            maxOrderNotional: uint64(_env("MAX_ORDER_NOTIONAL", 50_000e6, type(uint64).max)),
            maxCoreAgeMs: uint32(_env("MAX_CORE_AGE_MS", 2000, type(uint32).max)),
            maxStateAgeMs: uint32(_env("MAX_STATE_AGE_MS", 10_000, type(uint32).max))
        });

        uint256[] memory defaults = new uint256[](3);
        defaults[0] = 0; // BTC
        defaults[1] = 1; // ETH
        defaults[2] = 5; // SOL
        uint256[] memory raw = vm.envOr("ASSETS", ",", defaults);
        uint32[] memory assets = new uint32[](raw.length);
        for (uint256 i = 0; i < raw.length; i++) {
            if (raw[i] > type(uint32).max) revert OutOfRange("ASSETS", raw[i]);
            // forge-lint: disable-next-line(unsafe-typecast)
            assets[i] = uint32(raw[i]);
        }

        vm.startBroadcast(pk);
        address account = firm.createAccount(trader, coreAccount, rules, assets);
        vm.stopBroadcast();

        console.log("PropAccount", account);
        console.log("trader     ", trader);
        console.log("coreAccount", coreAccount);
    }

    /// Reads an optional uint env var and checks it fits the rule's type.
    function _env(string memory name, uint256 fallbackValue, uint256 max) internal view returns (uint256 v) {
        v = vm.envOr(name, fallbackValue);
        if (v > max) revert OutOfRange(name, v);
    }
}
