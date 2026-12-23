// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Base} from "./utils/Base.sol";
import {IPropAccount} from "../src/interfaces/IPropAccount.sol";

/// cancelOrder, reportResult, orders(), confirmClosed and halt.
contract PropAccountKeeperTest is Base {
    uint64 internal constant PX = 100_000e8;
    uint64 internal constant SZ = 0.1e8;

    function setUp() public override {
        super.setUp();
        activate();
    }

    function _place() internal returns (uint64) {
        vm.prank(trader);
        return acct.placeOrder(0, true, PX, SZ, false, 2);
    }

    function _cancel(uint64 oid) internal returns (uint64) {
        vm.prank(trader);
        return acct.cancelOrder(1, oid);
    }

    function _report(uint64 nonce, uint8 result, uint64 oid, uint64 filled, uint64 avg) internal {
        vm.prank(keeper);
        acct.reportResult(nonce, result, oid, filled, avg, "");
    }

    function _expectReportRevert(uint64 nonce, uint8 result, bytes memory err) internal {
        vm.prank(keeper);
        vm.expectRevert(err);
        acct.reportResult(nonce, result, 1, 0, 0, "");
    }

    function _breach() internal {
        report(90_000e6, 20_000e6, 1);
        acct.sync();
        assertEq(uint8(acct.status()), uint8(IPropAccount.Status.Closing));
    }

    // --- cancelOrder

    function test_cancel_notTrader() public {
        vm.prank(stranger);
        vm.expectRevert(IPropAccount.NotTrader.selector);
        acct.cancelOrder(0, 1);
    }

    function test_cancel_wrongStatus() public {
        _breach();
        vm.prank(trader);
        vm.expectRevert(abi.encodeWithSelector(IPropAccount.WrongStatus.selector, IPropAccount.Status.Closing));
        acct.cancelOrder(0, 1);
    }

    function test_cancel_success_noFreshnessNeeded() public {
        el1.setHalted(1);
        advance(60);
        arb.setBlock(31);
        vm.expectEmit(address(acct));
        emit IPropAccount.CancelIntent(1, 1, 555);
        uint64 n = _cancel(555);
        assertEq(n, 1);
        IPropAccount.Order memory o = acct.order(1);
        assertEq(uint8(o.kind), uint8(IPropAccount.Kind.Cancel));
        assertEq(o.asset, 1);
        assertEq(o.oid, 555);
        assertEq(o.elysiumBlock, 31);
        assertEq(o.coreHeight, el1.height());
    }

    // --- reportResult

    function test_report_notKeeper() public {
        _place();
        vm.prank(stranger);
        vm.expectRevert(IPropAccount.NotKeeper.selector);
        acct.reportResult(1, 2, 1, SZ, PX, "");
    }

    function test_report_unknownNonce() public {
        _expectReportRevert(1, 2, abi.encodeWithSelector(IPropAccount.UnknownNonce.selector, uint64(1)));
        _place();
        _expectReportRevert(0, 2, abi.encodeWithSelector(IPropAccount.UnknownNonce.selector, uint64(0)));
        _expectReportRevert(2, 2, abi.encodeWithSelector(IPropAccount.UnknownNonce.selector, uint64(2)));
    }

    function test_report_badResult() public {
        _place();
        _expectReportRevert(1, 0, abi.encodeWithSelector(IPropAccount.BadResult.selector, uint8(0)));
        _expectReportRevert(1, 6, abi.encodeWithSelector(IPropAccount.BadResult.selector, uint8(6)));
        // An Order does not take 5.
        _expectReportRevert(1, 5, abi.encodeWithSelector(IPropAccount.BadResult.selector, uint8(5)));
    }

    function test_report_cancelTakesDoneOrRejected() public {
        _cancel(9);
        _cancel(9);
        _expectReportRevert(1, 1, abi.encodeWithSelector(IPropAccount.BadResult.selector, uint8(1)));
        _expectReportRevert(1, 2, abi.encodeWithSelector(IPropAccount.BadResult.selector, uint8(2)));
        _expectReportRevert(1, 4, abi.encodeWithSelector(IPropAccount.BadResult.selector, uint8(4)));
        _report(1, 5, 0, 0, 0);
        _report(2, 3, 0, 0, 0);
        assertEq(acct.order(1).result, 5);
        assertEq(acct.order(2).result, 3);
        // A Cancel keeps the id of the order it cancels.
        assertEq(acct.order(1).oid, 9);
        _expectReportRevert(1, 5, abi.encodeWithSelector(IPropAccount.AlreadyReported.selector, uint64(1)));
    }

    function test_report_closeAllTakesDoneOrRejected() public {
        _breach();
        _expectReportRevert(1, 1, abi.encodeWithSelector(IPropAccount.BadResult.selector, uint8(1)));
        _expectReportRevert(1, 2, abi.encodeWithSelector(IPropAccount.BadResult.selector, uint8(2)));
        _expectReportRevert(1, 4, abi.encodeWithSelector(IPropAccount.BadResult.selector, uint8(4)));
        _report(1, 5, 0, 0, 0);
        assertEq(acct.order(1).result, 5);
        assertEq(acct.nextUnreported(), 2);
    }

    function test_report_closeAllRejected() public {
        _breach();
        _report(1, 3, 0, 0, 0);
        assertEq(acct.order(1).result, 3);
        _expectReportRevert(1, 5, abi.encodeWithSelector(IPropAccount.AlreadyReported.selector, uint64(1)));
    }

    function test_report_restingThenFilled() public {
        _place();
        vm.expectEmit(address(acct));
        emit IPropAccount.OrderResult(1, 1, 4321, 0, 0, "resting");
        vm.prank(keeper);
        acct.reportResult(1, 1, 4321, 0, 0, "resting");
        assertEq(acct.order(1).result, 1);
        assertEq(acct.order(1).oid, 4321);
        assertEq(acct.nextUnreported(), 2);

        // Resting can be reported again, with a partial fill.
        _report(1, 1, 4321, 0.04e8, PX);
        assertEq(acct.order(1).filledSz, 0.04e8);

        // The final report without an oid keeps the stored one.
        _report(1, 2, 0, SZ, PX - 1);
        IPropAccount.Order memory o = acct.order(1);
        assertEq(o.result, 2);
        assertEq(o.oid, 4321);
        assertEq(o.filledSz, SZ);
        assertEq(o.avgPx, PX - 1);

        _expectReportRevert(1, 2, abi.encodeWithSelector(IPropAccount.AlreadyReported.selector, uint64(1)));
        _expectReportRevert(1, 1, abi.encodeWithSelector(IPropAccount.AlreadyReported.selector, uint64(1)));
    }

    function test_report_finalIsFinal() public {
        _place();
        _place();
        _place();
        _report(1, 3, 0, 0, 0);
        _report(2, 4, 77, 0, 0);
        _report(3, 2, 78, SZ, PX);
        for (uint64 n = 1; n <= 3; n++) {
            for (uint8 r = 1; r <= 4; r++) {
                _expectReportRevert(n, r, abi.encodeWithSelector(IPropAccount.AlreadyReported.selector, n));
            }
        }
    }

    function test_report_nextUnreported_outOfOrder() public {
        _place();
        _place();
        _place();
        _place();
        assertEq(acct.nextUnreported(), 1);

        _report(3, 2, 3, SZ, PX);
        assertEq(acct.nextUnreported(), 1);
        _report(2, 1, 2, 0, 0);
        assertEq(acct.nextUnreported(), 1);
        _report(1, 3, 0, 0, 0);
        // 1, 2 (resting) and 3 are reported; 4 is not.
        assertEq(acct.nextUnreported(), 4);
        _report(4, 2, 4, SZ, PX);
        assertEq(acct.nextUnreported(), 5);

        // A final report for a resting order below nextUnreported does not move it.
        _report(2, 2, 2, SZ, PX);
        assertEq(acct.nextUnreported(), 5);

        // New intents start where the reports stopped.
        _place();
        assertEq(acct.nextUnreported(), 5);
        _report(5, 2, 5, SZ, PX);
        assertEq(acct.nextUnreported(), 6);
    }

    // --- orders()

    function test_orders_range() public {
        _place();
        _cancel(42);
        _place();

        IPropAccount.Order[] memory all = acct.orders(1, 4);
        assertEq(all.length, 3);
        assertEq(uint8(all[0].kind), uint8(IPropAccount.Kind.Order));
        assertEq(uint8(all[1].kind), uint8(IPropAccount.Kind.Cancel));
        assertEq(all[1].oid, 42);
        assertEq(uint8(all[2].kind), uint8(IPropAccount.Kind.Order));

        assertEq(acct.orders(0, 100).length, 3);
        assertEq(acct.orders(2, 3).length, 1);
        assertEq(acct.orders(2, 3)[0].oid, 42);
        assertEq(acct.orders(3, 2).length, 0);
        assertEq(acct.orders(4, 10).length, 0);
        assertEq(acct.orders(1, 1).length, 0);
        assertEq(acct.orders(acct.nextUnreported(), acct.nextNonce()).length, 3);
    }

    function test_order_unknownIsEmpty() public view {
        assertEq(uint8(acct.order(99).kind), uint8(IPropAccount.Kind.None));
    }

    // --- confirmClosed

    function test_confirmClosed_notKeeper() public {
        _breach();
        vm.prank(stranger);
        vm.expectRevert(IPropAccount.NotKeeper.selector);
        acct.confirmClosed();
    }

    function test_confirmClosed_needsClosing() public {
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(IPropAccount.WrongStatus.selector, IPropAccount.Status.Active));
        acct.confirmClosed();
    }

    function test_confirmClosed_needsFresh() public {
        _breach();
        report(89_000e6, 0, 0);
        advance(11);
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(IPropAccount.NotFresh.selector, 0, 0, 300, 11_000));
        acct.confirmClosed();
    }

    function test_confirmClosed_notFlat() public {
        _breach();
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(IPropAccount.NotFlat.selector, uint64(20_000e6), uint32(1)));
        acct.confirmClosed();

        report(89_000e6, 5, 0);
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(IPropAccount.NotFlat.selector, uint64(5), uint32(0)));
        acct.confirmClosed();

        report(89_000e6, 0, 1);
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(IPropAccount.NotFlat.selector, uint64(0), uint32(1)));
        acct.confirmClosed();
    }

    function test_confirmClosed_success() public {
        _breach();
        report(89_500e6, 0, 0);
        el1.setHeight(9000);
        vm.expectEmit(address(acct));
        emit IPropAccount.Closed(89_500e6, 9000);
        vm.prank(keeper);
        acct.confirmClosed();
        assertEq(uint8(acct.status()), uint8(IPropAccount.Status.Closed));

        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(IPropAccount.WrongStatus.selector, IPropAccount.Status.Closed));
        acct.confirmClosed();
        assertEq(uint8(acct.sync()), uint8(IPropAccount.Status.Closed));
    }

    // --- halt

    function test_halt_notFirm() public {
        vm.prank(trader);
        vm.expectRevert(IPropAccount.NotFirm.selector);
        acct.halt();
    }

    function test_halt_active() public {
        _place();
        report(101_000e6, 10_000e6, 1);
        vm.expectEmit(address(acct));
        emit IPropAccount.CloseAll(2, 3, 101_000e6, uint64(HEIGHT0));
        vm.prank(firm);
        acct.halt();
        assertEq(uint8(acct.status()), uint8(IPropAccount.Status.Closing));
        assertEq(acct.closeReason(), 3);
        assertEq(uint8(acct.order(2).kind), uint8(IPropAccount.Kind.CloseAll));

        vm.prank(firm);
        vm.expectRevert(abi.encodeWithSelector(IPropAccount.WrongStatus.selector, IPropAccount.Status.Closing));
        acct.halt();
    }

    function test_halt_pending_staleAllowed() public {
        address c2 = makeAddr("c2");
        vm.prank(firm);
        address a2 = propFirm.createAccount(trader, c2, defaultRules(), defaultAssets());
        IPropAccount p = IPropAccount(a2);
        el1.setHalted(1);
        vm.expectEmit(a2);
        emit IPropAccount.CloseAll(1, 3, 0, uint64(HEIGHT0));
        vm.prank(firm);
        p.halt();
        assertEq(uint8(p.status()), uint8(IPropAccount.Status.Closing));
        assertEq(p.closeReason(), 3);
    }
}
