// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Base} from "./utils/Base.sol";
import {NoReturnToken, FalseToken} from "./utils/Mocks.sol";
import {PropAccount} from "../src/PropAccount.sol";
import {PropFirm} from "../src/PropFirm.sol";
import {SafeTransfer} from "../src/SafeTransfer.sol";
import {IPropAccount} from "../src/interfaces/IPropAccount.sol";

/// owed(), requestPayout and withdrawEscrow.
contract PropAccountPayoutTest is Base {
    function _pass() internal {
        activate();
        report(110_000e6, 0, 0);
        acct.sync();
        assertTrue(acct.passed());
    }

    function _close() internal {
        report(90_000e6, 0, 0);
        acct.sync();
        vm.prank(keeper);
        acct.confirmClosed();
        assertEq(uint8(acct.status()), uint8(IPropAccount.Status.Closed));
    }

    // --- owed

    function test_owed_zeroWhenPending() public {
        fund(address(acct), 1_000_000e6);
        report(200_000e6, 0, 0);
        assertEq(acct.owed(), 0);
    }

    function test_owed_zeroUntilPassed() public {
        fund(address(acct), 1_000_000e6);
        activate();
        report(107_000e6, 0, 0);
        acct.sync();
        assertFalse(acct.passed());
        assertEq(acct.owed(), 0);
    }

    function test_owed_math() public {
        fund(address(acct), 1_000_000e6);
        _pass();
        // (110,000 - 100,000) * 80% = 8,000 USD.
        assertEq(acct.owed(), 8000e6);
        // It uses the latest snapshot, even below the target once passed.
        report(105_000e6, 0, 0);
        assertEq(acct.owed(), 4000e6);
        report(100_000e6, 0, 0);
        assertEq(acct.owed(), 0);
        report(99_000e6, 0, 0);
        assertEq(acct.owed(), 0);
    }

    function test_owed_cappedAtBalance() public {
        fund(address(acct), 5000e6);
        _pass();
        assertEq(acct.owed(), 5000e6);
    }

    function test_owed_noTargetNeedsNoPass() public {
        IPropAccount.Rules memory r = defaultRules();
        r.profitTargetBps = 0;
        address c2 = makeAddr("c2");
        PropAccount p = newAccount(c2, r);
        fund(address(p), 1_000_000e6);
        reportFor(c2, START, 0, 0);
        p.sync();
        reportFor(c2, 101_000e6, 0, 0);
        assertEq(p.owed(), 800e6);
    }

    function test_owed_zeroWhenClosing() public {
        fund(address(acct), 1_000_000e6);
        _pass();
        vm.prank(firm);
        acct.halt();
        assertEq(acct.owed(), 0);
    }

    function test_owed_subtractsPaidOut() public {
        fund(address(acct), 1_000_000e6);
        _pass();
        vm.prank(trader);
        acct.requestPayout();
        assertEq(acct.paidOut(), 8000e6);
        assertEq(acct.owed(), 0);
        report(115_000e6, 0, 0);
        // 15,000 * 80% = 12,000, less 8,000 paid.
        assertEq(acct.owed(), 4000e6);
        // Below the paid share, nothing is owed.
        report(104_000e6, 0, 0);
        assertEq(acct.owed(), 0);
    }

    // --- requestPayout

    function test_payout_notTrader() public {
        _pass();
        vm.prank(stranger);
        vm.expectRevert(IPropAccount.NotTrader.selector);
        acct.requestPayout();
    }

    function test_payout_wrongStatus() public {
        vm.prank(trader);
        vm.expectRevert(abi.encodeWithSelector(IPropAccount.WrongStatus.selector, IPropAccount.Status.Pending));
        acct.requestPayout();
    }

    function test_payout_notFresh() public {
        fund(address(acct), 1_000_000e6);
        _pass();
        el1.setState(1);
        vm.prank(trader);
        vm.expectRevert(abi.encodeWithSelector(IPropAccount.NotFresh.selector, 1, 0, 300, 0));
        acct.requestPayout();
    }

    function test_payout_notFlat() public {
        fund(address(acct), 1_000_000e6);
        _pass();
        report(110_000e6, 30_000e6, 2);
        vm.prank(trader);
        vm.expectRevert(abi.encodeWithSelector(IPropAccount.NotFlat.selector, uint64(30_000e6), uint32(2)));
        acct.requestPayout();
    }

    function test_payout_notPassed() public {
        fund(address(acct), 1_000_000e6);
        activate();
        report(107_000e6, 0, 0);
        vm.prank(trader);
        vm.expectRevert(IPropAccount.NotPassed.selector);
        acct.requestPayout();
    }

    function test_payout_nothingOwed_noProfit() public {
        fund(address(acct), 1_000_000e6);
        _pass();
        report(99_000e6, 0, 0);
        vm.prank(trader);
        vm.expectRevert(IPropAccount.NothingOwed.selector);
        acct.requestPayout();
    }

    function test_payout_nothingOwed_noEscrow() public {
        _pass();
        vm.prank(trader);
        vm.expectRevert(IPropAccount.NothingOwed.selector);
        acct.requestPayout();
    }

    function test_payout_success() public {
        fund(address(acct), 20_000e6);
        _pass();
        vm.expectEmit(address(acct));
        emit IPropAccount.PaidOut(trader, 8000e6, 110_000e6);
        vm.prank(trader);
        uint256 amount = acct.requestPayout();
        assertEq(amount, 8000e6);
        assertEq(token.balanceOf(trader), 8000e6);
        assertEq(token.balanceOf(address(acct)), 12_000e6);
        assertEq(acct.paidOut(), 8000e6);

        vm.prank(trader);
        vm.expectRevert(IPropAccount.NothingOwed.selector);
        acct.requestPayout();
    }

    function test_payout_partialThenRest() public {
        fund(address(acct), 3000e6);
        _pass();
        vm.prank(trader);
        assertEq(acct.requestPayout(), 3000e6);
        fund(address(acct), 10_000e6);
        vm.prank(trader);
        assertEq(acct.requestPayout(), 5000e6);
        assertEq(acct.paidOut(), 8000e6);
        assertEq(token.balanceOf(trader), 8000e6);
    }

    function test_payout_tokenWithoutReturnValue() public {
        NoReturnToken t = new NoReturnToken();
        PropFirm f = new PropFirm(firm, keeper, rs, address(t));
        address c2 = makeAddr("c2");
        IPropAccount.Rules memory r = defaultRules();
        r.profitTargetBps = 0;
        vm.prank(firm);
        PropAccount p = PropAccount(f.createAccount(trader, c2, r, defaultAssets()));
        t.mint(address(p), 1_000_000e6);
        reportFor(c2, START, 0, 0);
        p.sync();
        reportFor(c2, 110_000e6, 0, 0);
        vm.prank(trader);
        assertEq(p.requestPayout(), 8000e6);
        assertEq(t.balanceOf(trader), 8000e6);
    }

    function test_payout_tokenReturningFalse() public {
        FalseToken t = new FalseToken();
        PropFirm f = new PropFirm(firm, keeper, rs, address(t));
        address c2 = makeAddr("c2");
        IPropAccount.Rules memory r = defaultRules();
        r.profitTargetBps = 0;
        vm.prank(firm);
        PropAccount p = PropAccount(f.createAccount(trader, c2, r, defaultAssets()));
        t.mint(address(p), 1_000_000e6);
        reportFor(c2, START, 0, 0);
        p.sync();
        reportFor(c2, 110_000e6, 0, 0);
        vm.prank(trader);
        vm.expectRevert(
            abi.encodeWithSelector(SafeTransfer.TransferFailed.selector, address(t), trader, uint256(8000e6))
        );
        p.requestPayout();
        assertEq(p.paidOut(), 0);
    }

    // --- withdrawEscrow

    function test_withdraw_notFirm() public {
        vm.prank(trader);
        vm.expectRevert(IPropAccount.NotFirm.selector);
        acct.withdrawEscrow(1);
    }

    function test_withdraw_onlyClosed() public {
        fund(address(acct), 10_000e6);
        vm.prank(firm);
        vm.expectRevert(abi.encodeWithSelector(IPropAccount.WrongStatus.selector, IPropAccount.Status.Pending));
        acct.withdrawEscrow(1);

        activate();
        vm.prank(firm);
        vm.expectRevert(abi.encodeWithSelector(IPropAccount.WrongStatus.selector, IPropAccount.Status.Active));
        acct.withdrawEscrow(1);

        report(90_000e6, 0, 0);
        acct.sync();
        vm.prank(firm);
        vm.expectRevert(abi.encodeWithSelector(IPropAccount.WrongStatus.selector, IPropAccount.Status.Closing));
        acct.withdrawEscrow(1);
    }

    function test_withdraw_success() public {
        fund(address(acct), 10_000e6);
        activate();
        _close();
        vm.expectEmit(address(acct));
        emit IPropAccount.EscrowWithdrawn(firm, 6000e6);
        vm.prank(firm);
        acct.withdrawEscrow(6000e6);
        assertEq(token.balanceOf(firm), 6000e6);
        assertEq(token.balanceOf(address(acct)), 4000e6);

        // More than the balance fails in the token.
        vm.prank(firm);
        vm.expectRevert();
        acct.withdrawEscrow(4001e6);
    }

    // --- fuzz: owed

    function testFuzz_owed(int64 equity, uint16 shareBps, uint256 balance, uint256 firstPaid) public {
        shareBps = uint16(bound(shareBps, 0, 10_000));
        balance = bound(balance, 0, 1e18);
        equity = int64(bound(int256(equity), -1e15, 1e16));

        IPropAccount.Rules memory r = defaultRules();
        r.profitTargetBps = 0;
        r.profitShareBps = shareBps;
        r.maxDrawdownBps = 10_000;
        r.dailyLossBps = 10_000;
        address c2 = makeAddr("fuzzcore");
        PropAccount p = newAccount(c2, r);
        fund(address(p), balance);
        reportFor(c2, START, 0, 0);
        p.sync();

        // Optionally pay some out first at a higher equity, to cover the paidOut subtraction.
        uint256 paid;
        reportFor(c2, START + 50_000e6, 0, 0);
        uint256 firstOwed = p.owed();
        if (firstOwed > 0) {
            firstPaid = bound(firstPaid, 0, 1);
            if (firstPaid == 1) {
                vm.prank(trader);
                paid = p.requestPayout();
            }
        }
        assertEq(p.paidOut(), paid);

        reportFor(c2, equity, 0, 0);
        uint256 expected;
        int256 profit = int256(equity) - int256(START);
        if (profit > 0) {
            uint256 share = uint256(profit) * shareBps / 10_000;
            if (share > paid) {
                expected = share - paid;
                uint256 left = balance - paid;
                if (expected > left) expected = left;
            }
        }
        assertEq(p.owed(), expected);
    }
}
