// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Test} from "forge-std/Test.sol";
import {Deploy} from "../script/Deploy.s.sol";
import {CreateAccount} from "../script/CreateAccount.s.sol";
import {PropFirm} from "../src/PropFirm.sol";
import {PropAccount} from "../src/PropAccount.sol";
import {ReportedState} from "../src/ReportedState.sol";
import {TestUSDC} from "../src/TestUSDC.sol";
import {IPropAccount} from "../src/interfaces/IPropAccount.sol";

/// Runs both scripts in the test EVM, with no network and no precompiles.
contract ScriptsTest is Test {
    string internal constant OUT = "./deployments/script-test.json";
    uint256 internal constant PK = 0xA11CE;

    function test_deployThenCreateAccount() public {
        address deployer = vm.addr(PK);
        address keeper = makeAddr("keeper");
        vm.setEnv("PRIVATE_KEY", vm.toString(PK));
        vm.setEnv("KEEPER", vm.toString(keeper));
        vm.setEnv("DEPLOYMENTS_FILE", OUT);

        new Deploy().run();

        string memory json = vm.readFile(OUT);
        assertEq(vm.parseJsonUint(json, ".chainId"), block.chainid);
        assertEq(vm.parseJsonUint(json, ".elysiumBlock"), block.number);
        assertEq(vm.parseJsonAddress(json, ".keeper"), keeper);
        assertEq(vm.parseJsonAddress(json, ".firm"), deployer);
        PropFirm firm = PropFirm(vm.parseJsonAddress(json, ".propFirm"));
        ReportedState state = ReportedState(vm.parseJsonAddress(json, ".reportedState"));
        TestUSDC token = TestUSDC(vm.parseJsonAddress(json, ".testUSDC"));
        vm.removeFile(OUT);

        assertEq(firm.firm(), deployer);
        assertEq(firm.keeper(), keeper);
        assertEq(address(firm.accountState()), address(state));
        assertEq(firm.payoutToken(), address(token));
        assertEq(state.owner(), deployer);
        assertTrue(state.reporters(keeper));
        assertEq(token.owner(), deployer);

        address trader = makeAddr("trader");
        address core = makeAddr("core");
        vm.setEnv("FIRM", vm.toString(address(firm)));
        vm.setEnv("TRADER", vm.toString(trader));
        vm.setEnv("CORE_ACCOUNT", vm.toString(core));
        vm.setEnv("ASSETS", "0,1,5,10");
        vm.setEnv("PROFIT_TARGET_BPS", "0");

        new CreateAccount().run();

        PropAccount acct = PropAccount(firm.accountOfCore(core));
        assertTrue(address(acct) != address(0));
        assertEq(acct.trader(), trader);
        IPropAccount.Rules memory r = acct.rules();
        assertEq(r.maxLeverageX100, 500);
        assertEq(r.maxDrawdownBps, 1000);
        assertEq(r.dailyLossBps, 500);
        assertEq(r.profitTargetBps, 0);
        assertEq(r.profitShareBps, 8000);
        assertEq(r.maxOrderNotional, 50_000e6);
        assertEq(r.maxCoreAgeMs, 2000);
        assertEq(r.maxStateAgeMs, 10_000);
        uint32[] memory a = acct.allowedAssets();
        assertEq(a.length, 4);
        assertEq(a[3], 10);
    }
}
