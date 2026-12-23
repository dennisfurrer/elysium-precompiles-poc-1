// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Base} from "./utils/Base.sol";
import {PropAccount} from "../src/PropAccount.sol";
import {IPropAccount} from "../src/interfaces/IPropAccount.sol";
import {IPropFirm} from "../src/interfaces/IPropFirm.sol";

contract PropFirmTest is Base {
    function test_config() public view {
        assertEq(propFirm.firm(), firm);
        assertEq(propFirm.keeper(), keeper);
        assertEq(address(propFirm.accountState()), address(rs));
        assertEq(propFirm.payoutToken(), address(token));
    }

    function test_createAccount_onlyFirm() public {
        IPropAccount.Rules memory r = defaultRules();
        uint32[] memory a = defaultAssets();
        vm.prank(stranger);
        vm.expectRevert(IPropFirm.NotFirm.selector);
        propFirm.createAccount(trader, makeAddr("core2"), r, a);
    }

    function test_createAccount_coreAccountTaken() public {
        IPropAccount.Rules memory r = defaultRules();
        uint32[] memory a = defaultAssets();
        vm.prank(firm);
        vm.expectRevert(abi.encodeWithSelector(IPropFirm.CoreAccountTaken.selector, core, address(acct)));
        propFirm.createAccount(stranger, core, r, a);
    }

    function test_createAccount_emitsAndLists() public {
        address core2 = makeAddr("core2");
        address trader2 = makeAddr("trader2");
        IPropAccount.Rules memory r = defaultRules();
        uint32[] memory a = defaultAssets();

        vm.expectEmit(false, true, true, false, address(propFirm));
        emit IPropFirm.AccountCreated(address(0), trader2, core2);
        vm.prank(firm);
        address second = propFirm.createAccount(trader2, core2, r, a);

        address core3 = makeAddr("core3");
        vm.prank(firm);
        address third = propFirm.createAccount(trader, core3, r, a);

        // The indexed account address in the event is checked separately.
        assertTrue(second != address(0));

        assertEq(propFirm.accountCount(), 3);
        address[] memory all = propFirm.allAccounts();
        assertEq(all.length, 3);
        assertEq(all[0], address(acct));
        assertEq(all[1], second);
        assertEq(all[2], third);

        address[] memory mine = propFirm.accountsOf(trader);
        assertEq(mine.length, 2);
        assertEq(mine[0], address(acct));
        assertEq(mine[1], third);
        assertEq(propFirm.accountsOf(trader2).length, 1);
        assertEq(propFirm.accountsOf(stranger).length, 0);

        assertEq(propFirm.accountOfCore(core), address(acct));
        assertEq(propFirm.accountOfCore(core2), second);
        assertEq(propFirm.accountOfCore(stranger), address(0));
    }

    function test_createAccount_eventAccountAddress() public {
        address core2 = makeAddr("core2");
        IPropAccount.Rules memory r = defaultRules();
        uint32[] memory a = defaultAssets();
        address predicted = vm.computeCreateAddress(address(propFirm), vm.getNonce(address(propFirm)));
        vm.expectEmit(true, true, true, true, address(propFirm));
        emit IPropFirm.AccountCreated(predicted, trader, core2);
        vm.prank(firm);
        address made = propFirm.createAccount(trader, core2, r, a);
        assertEq(made, predicted);
    }

    function test_account_config() public view {
        assertEq(acct.firm(), firm);
        assertEq(acct.trader(), trader);
        assertEq(acct.keeper(), keeper);
        assertEq(acct.coreAccount(), core);
        assertEq(address(acct.accountState()), address(rs));
        assertEq(acct.payoutToken(), address(token));
        assertEq(uint8(acct.status()), uint8(IPropAccount.Status.Pending));
        assertEq(acct.nextNonce(), 1);
        assertEq(acct.nextUnreported(), 1);

        IPropAccount.Rules memory r = acct.rules();
        IPropAccount.Rules memory d = defaultRules();
        assertEq(r.maxLeverageX100, d.maxLeverageX100);
        assertEq(r.maxDrawdownBps, d.maxDrawdownBps);
        assertEq(r.dailyLossBps, d.dailyLossBps);
        assertEq(r.profitTargetBps, d.profitTargetBps);
        assertEq(r.profitShareBps, d.profitShareBps);
        assertEq(r.maxOrderNotional, d.maxOrderNotional);
        assertEq(r.maxCoreAgeMs, d.maxCoreAgeMs);
        assertEq(r.maxStateAgeMs, d.maxStateAgeMs);

        uint32[] memory a = acct.allowedAssets();
        assertEq(a.length, 3);
        assertEq(a[0], 0);
        assertEq(a[1], 1);
        assertEq(a[2], 5);
        assertTrue(acct.allowed(0));
        assertTrue(acct.allowed(5));
        assertFalse(acct.allowed(2));
    }

    function test_account_duplicateAssetsListedOnce() public {
        uint32[] memory a = new uint32[](4);
        a[0] = 7;
        a[1] = 7;
        a[2] = 3;
        a[3] = 7;
        IPropAccount.Rules memory r = defaultRules();
        vm.prank(firm);
        PropAccount p = PropAccount(propFirm.createAccount(trader, makeAddr("core2"), r, a));
        uint32[] memory got = p.allowedAssets();
        assertEq(got.length, 2);
        assertEq(got[0], 7);
        assertEq(got[1], 3);
    }
}
