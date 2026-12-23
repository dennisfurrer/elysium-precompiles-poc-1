// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Base} from "./utils/Base.sol";
import {IAccountState} from "../src/interfaces/IAccountState.sol";
import {IReportedState} from "../src/interfaces/IReportedState.sol";

contract ReportedStateTest is Base {
    function test_owner() public view {
        assertEq(rs.owner(), address(this));
        assertTrue(rs.reporters(keeper));
        assertFalse(rs.reporters(stranger));
    }

    function test_setReporter_onlyOwner() public {
        vm.prank(stranger);
        vm.expectRevert(IReportedState.NotOwner.selector);
        rs.setReporter(stranger, true);
    }

    function test_setReporter_emitsAndToggles() public {
        vm.expectEmit(address(rs));
        emit IReportedState.ReporterSet(stranger, true);
        rs.setReporter(stranger, true);
        assertTrue(rs.reporters(stranger));

        rs.setReporter(stranger, false);
        assertFalse(rs.reporters(stranger));
        vm.prank(stranger);
        vm.expectRevert(IReportedState.NotReporter.selector);
        rs.report(core, 1, 0, 0, nowMs());
    }

    function test_report_notReporter() public {
        vm.prank(stranger);
        vm.expectRevert(IReportedState.NotReporter.selector);
        rs.report(core, 1, 0, 0, nowMs());
    }

    function test_report_storesSnapshot() public {
        el1.setHeight(12_345);
        el1.setTimeMs(nowMs() - 250);
        arb.setBlock(999);
        uint64 asOf = nowMs() - 100;

        vm.expectEmit(address(rs));
        emit IReportedState.Reported(core, -5, 42, 3, asOf, 12_345, nowMs() - 250);
        vm.prank(keeper);
        rs.report(core, -5, 42, 3, asOf);

        IAccountState.Snapshot memory s = rs.snapshot(core);
        assertEq(s.equity, -5);
        assertEq(s.notional, 42);
        assertEq(s.positions, 3);
        assertEq(s.asOfMs, asOf);
        assertEq(s.coreHeight, 12_345);
        assertEq(s.coreTimeMs, nowMs() - 250);
        assertEq(s.elysiumBlock, 999);
    }

    function test_snapshot_zeroWhenNeverReported() public view {
        IAccountState.Snapshot memory s = rs.snapshot(stranger);
        assertEq(s.equity, 0);
        assertEq(s.notional, 0);
        assertEq(s.positions, 0);
        assertEq(s.asOfMs, 0);
        assertEq(s.coreHeight, 0);
        assertEq(s.coreTimeMs, 0);
        assertEq(s.elysiumBlock, 0);
    }

    function test_report_fromTheFuture() public {
        uint64 asOf = nowMs() + 5001;
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(IReportedState.FromTheFuture.selector, asOf, uint256(nowMs())));
        rs.report(core, 1, 0, 0, asOf);
    }

    function test_report_futureSlackAllowed() public {
        vm.prank(keeper);
        rs.report(core, 1, 0, 0, nowMs() + 5000);
        assertEq(rs.snapshot(core).asOfMs, nowMs() + 5000);
    }

    function test_report_older() public {
        vm.prank(keeper);
        rs.report(core, 1, 0, 0, nowMs());
        uint64 last = nowMs();
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(IReportedState.Older.selector, last - 1, last));
        rs.report(core, 2, 0, 0, last - 1);
    }

    function test_report_equalAllowed() public {
        vm.prank(keeper);
        rs.report(core, 1, 0, 0, nowMs());
        vm.prank(keeper);
        rs.report(core, 2, 0, 0, nowMs());
        assertEq(rs.snapshot(core).equity, 2);
    }

    function test_report_perAccountOrdering() public {
        vm.prank(keeper);
        rs.report(core, 1, 0, 0, nowMs());
        // Another account is not held back by the first account's time.
        vm.prank(keeper);
        rs.report(stranger, 1, 0, 0, nowMs() - 1000);
        assertEq(rs.snapshot(stranger).asOfMs, nowMs() - 1000);
    }
}
