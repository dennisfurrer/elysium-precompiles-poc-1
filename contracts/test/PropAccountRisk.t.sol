// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Base} from "./utils/Base.sol";
import {PropAccount} from "../src/PropAccount.sol";
import {IPropAccount} from "../src/interfaces/IPropAccount.sol";
import {IAccountState} from "../src/interfaces/IAccountState.sol";

/// Freshness, sync and placeOrder.
contract PropAccountRiskTest is Base {
    uint64 internal constant PX = 100_000e8; // 100,000 USD
    uint64 internal constant SZ = 0.1e8; // notional 10,000 USD
    uint8 internal constant GTC = 2;
    uint8 internal constant FRONTEND_MARKET = 4;

    // --- freshness

    function _fresh() internal view returns (bool f, uint256 st, uint256 h, uint256 age, uint256 stateAge) {
        IAccountState.Snapshot memory s;
        (f, st, h, age, stateAge, s) = acct.freshness();
    }

    function test_freshness_neverReported() public view {
        (bool f,,,, uint256 stateAge) = _fresh();
        assertFalse(f);
        // asOfMs is 0, so the state age is the full status time.
        assertEq(stateAge, nowMs());
    }

    function test_freshness_true() public {
        report(START, 1, 2);
        (bool f, uint256 st, uint256 h, uint256 age, uint256 stateAge, IAccountState.Snapshot memory s) =
            acct.freshness();
        assertTrue(f);
        assertEq(st, 0);
        assertEq(h, 0);
        assertEq(age, 300);
        assertEq(stateAge, 0);
        assertEq(s.equity, START);
        assertEq(s.notional, 1);
        assertEq(s.positions, 2);
        assertEq(s.coreHeight, HEIGHT0);
    }

    function test_freshness_coreStateNotZero() public {
        report(START, 0, 0);
        el1.setState(1);
        (bool f, uint256 st,,,) = _fresh();
        assertFalse(f);
        assertEq(st, 1);
    }

    function test_freshness_halted() public {
        report(START, 0, 0);
        el1.setHalted(1);
        (bool f,, uint256 h,,) = _fresh();
        assertFalse(f);
        assertEq(h, 1);
    }

    function test_freshness_coreAge() public {
        report(START, 0, 0);
        el1.setAgeMs(2000);
        (bool f,,,,) = _fresh();
        assertTrue(f);
        el1.setAgeMs(2001);
        uint256 age;
        (f,,, age,) = _fresh();
        assertFalse(f);
        assertEq(age, 2001);
    }

    function test_freshness_snapshotAge() public {
        report(START, 0, 0);
        advance(10);
        (bool f,,,, uint256 stateAge) = _fresh();
        assertTrue(f);
        assertEq(stateAge, 10_000);
        el1.setTimeMs(nowMs() + 1);
        (f,,,, stateAge) = _fresh();
        assertFalse(f);
        assertEq(stateAge, 10_001);
    }

    function test_freshness_snapshotAheadOfStatusIsAgeZero() public {
        report(START, 0, 0);
        el1.setTimeMs(nowMs() - 1500);
        (bool f,,,, uint256 stateAge) = _fresh();
        assertTrue(f);
        assertEq(stateAge, 0);
    }

    // --- sync

    function test_sync_activates() public {
        report(START, 0, 0);
        vm.expectEmit(address(acct));
        emit IPropAccount.Activated(START, uint64(HEIGHT0));
        IPropAccount.Status s = acct.sync();
        assertEq(uint8(s), uint8(IPropAccount.Status.Active));
        assertEq(acct.startEquity(), START);
        assertEq(acct.dayStartEquity(), START);
        assertEq(acct.day(), nowMs() / 86_400_000);
        assertEq(acct.floor(), 90_000e6);
        assertEq(acct.dailyFloor(), 95_000e6);
        assertEq(acct.target(), 108_000e6);
    }

    function test_sync_zeroEquityStaysPending() public {
        report(0, 0, 0);
        assertEq(uint8(acct.sync()), uint8(IPropAccount.Status.Pending));
        report(-1, 0, 0);
        assertEq(uint8(acct.sync()), uint8(IPropAccount.Status.Pending));
        assertEq(acct.startEquity(), 0);
    }

    function test_sync_neverReportedStaysPending() public {
        assertEq(uint8(acct.sync()), uint8(IPropAccount.Status.Pending));
    }

    function test_sync_staleDoesNothing_pending() public {
        report(START, 0, 0);
        el1.setHalted(1);
        assertEq(uint8(acct.sync()), uint8(IPropAccount.Status.Pending));
        assertEq(acct.startEquity(), 0);
    }

    function test_sync_staleDoesNothing_active() public {
        activate();
        report(80_000e6, 0, 0);
        advance(11);
        vm.recordLogs();
        assertEq(uint8(acct.sync()), uint8(IPropAccount.Status.Active));
        assertEq(vm.getRecordedLogs().length, 0);
        assertEq(acct.nextNonce(), 1);
    }

    function test_sync_rollsDay() public {
        activate();
        uint64 d0 = acct.day();
        advance(1 days);
        report(99_000e6, 0, 0);
        vm.expectEmit(address(acct));
        emit IPropAccount.DayRolled(d0 + 1, 99_000e6);
        acct.sync();
        assertEq(acct.day(), d0 + 1);
        assertEq(acct.dayStartEquity(), 99_000e6);
        assertEq(acct.dailyFloor(), 94_050e6);
        assertEq(acct.startEquity(), START);
    }

    function test_sync_dailyLossSeenAfterMidnightStillCloses() public {
        activate();
        uint64 d0 = acct.day();
        advance(1 days);
        // 6% down from the day start: through the 5% daily floor, above the 10% drawdown floor.
        report(94_000e6, 0, 0);
        assertEq(uint8(acct.sync()), uint8(IPropAccount.Status.Closing));
        assertEq(acct.closeReason(), 2);
        assertEq(acct.day(), d0);
    }

    function test_sync_noRollSameDay() public {
        activate();
        report(99_000e6, 0, 0);
        acct.sync();
        assertEq(acct.dayStartEquity(), START);
    }

    function test_sync_passes() public {
        activate();
        report(107_999_999_999, 0, 0);
        acct.sync();
        assertFalse(acct.passed());

        report(108_000e6, 0, 0);
        vm.expectEmit(address(acct));
        emit IPropAccount.Passed(108_000e6, uint64(HEIGHT0));
        acct.sync();
        assertTrue(acct.passed());

        // Passing is recorded once.
        report(110_000e6, 0, 0);
        vm.recordLogs();
        acct.sync();
        assertEq(vm.getRecordedLogs().length, 0);
    }

    function test_sync_noTargetNeverPasses() public {
        IPropAccount.Rules memory r = defaultRules();
        r.profitTargetBps = 0;
        address c2 = makeAddr("c2");
        PropAccount p = newAccount(c2, r);
        reportFor(c2, START, 0, 0);
        p.sync();
        reportFor(c2, 200_000e6, 0, 0);
        p.sync();
        assertFalse(p.passed());
        assertEq(p.target(), 0);
    }

    function test_sync_drawdownBreach() public {
        activate();
        report(90_000e6, 0, 0);
        el1.setHeight(6000);
        arb.setBlock(888);
        vm.expectEmit(address(acct));
        emit IPropAccount.CloseAll(1, 1, 90_000e6, 6000);
        assertEq(uint8(acct.sync()), uint8(IPropAccount.Status.Closing));
        assertEq(acct.closeReason(), 1);
        assertEq(acct.nextNonce(), 2);

        IPropAccount.Order memory o = acct.order(1);
        assertEq(uint8(o.kind), uint8(IPropAccount.Kind.CloseAll));
        assertEq(o.coreHeight, 6000);
        assertEq(o.elysiumBlock, 888);
        assertEq(o.result, 0);
    }

    function test_sync_dailyBreach() public {
        activate();
        report(95_000e6 + 1, 0, 0);
        acct.sync();
        assertEq(uint8(acct.status()), uint8(IPropAccount.Status.Active));

        report(95_000e6, 0, 0);
        vm.expectEmit(address(acct));
        emit IPropAccount.CloseAll(1, 2, 95_000e6, uint64(HEIGHT0));
        acct.sync();
        assertEq(uint8(acct.status()), uint8(IPropAccount.Status.Closing));
        assertEq(acct.closeReason(), 2);
        assertEq(uint8(acct.order(1).kind), uint8(IPropAccount.Kind.CloseAll));
    }

    function test_sync_closingDoesNothing() public {
        activate();
        report(90_000e6, 0, 0);
        acct.sync();
        report(50_000e6, 0, 0);
        assertEq(uint8(acct.sync()), uint8(IPropAccount.Status.Closing));
        assertEq(acct.nextNonce(), 2);
        assertEq(acct.closeReason(), 1);
    }

    // --- placeOrder reverts

    function test_place_notTrader() public {
        activate();
        vm.prank(stranger);
        vm.expectRevert(IPropAccount.NotTrader.selector);
        acct.placeOrder(0, true, PX, SZ, false, GTC);
    }

    function test_place_wrongStatus() public {
        vm.prank(trader);
        vm.expectRevert(abi.encodeWithSelector(IPropAccount.WrongStatus.selector, IPropAccount.Status.Pending));
        acct.placeOrder(0, true, PX, SZ, false, GTC);

        activate();
        report(90_000e6, 0, 0);
        acct.sync();
        vm.prank(trader);
        vm.expectRevert(abi.encodeWithSelector(IPropAccount.WrongStatus.selector, IPropAccount.Status.Closing));
        acct.placeOrder(0, true, PX, SZ, true, GTC);
    }

    function test_place_badTif() public {
        activate();
        vm.prank(trader);
        vm.expectRevert(abi.encodeWithSelector(IPropAccount.BadTif.selector, uint8(0)));
        acct.placeOrder(0, true, PX, SZ, false, 0);
        vm.prank(trader);
        vm.expectRevert(abi.encodeWithSelector(IPropAccount.BadTif.selector, uint8(5)));
        acct.placeOrder(0, true, PX, SZ, true, 5);
    }

    function test_place_badOrder() public {
        activate();
        vm.prank(trader);
        vm.expectRevert(IPropAccount.BadOrder.selector);
        acct.placeOrder(0, true, PX, 0, false, GTC);
        vm.prank(trader);
        vm.expectRevert(IPropAccount.BadOrder.selector);
        acct.placeOrder(0, true, 0, SZ, true, GTC);
    }

    function test_place_assetNotAllowed() public {
        activate();
        vm.prank(trader);
        vm.expectRevert(abi.encodeWithSelector(IPropAccount.AssetNotAllowed.selector, uint32(2)));
        acct.placeOrder(2, true, PX, SZ, false, GTC);
    }

    function test_place_notFresh() public {
        activate();
        el1.setHalted(1);
        el1.setAgeMs(2500);
        vm.prank(trader);
        vm.expectRevert(abi.encodeWithSelector(IPropAccount.NotFresh.selector, 0, 1, 2500, 0));
        acct.placeOrder(0, true, PX, SZ, false, GTC);
    }

    function test_place_notFresh_snapshotAge() public {
        activate();
        advance(11);
        vm.prank(trader);
        vm.expectRevert(abi.encodeWithSelector(IPropAccount.NotFresh.selector, 0, 0, 300, 11_000));
        acct.placeOrder(0, true, PX, SZ, false, GTC);
    }

    function test_place_breached_drawdown() public {
        activate();
        report(90_000e6, 0, 0);
        vm.prank(trader);
        vm.expectRevert(abi.encodeWithSelector(IPropAccount.Breached.selector, int64(90_000e6), int64(90_000e6)));
        acct.placeOrder(0, true, PX, SZ, false, GTC);
    }

    function test_place_breached_daily() public {
        activate();
        report(94_000e6, 0, 0);
        vm.prank(trader);
        vm.expectRevert(abi.encodeWithSelector(IPropAccount.Breached.selector, int64(94_000e6), int64(95_000e6)));
        acct.placeOrder(0, true, PX, SZ, false, GTC);
    }

    function test_place_orderTooLarge() public {
        activate();
        // 0.50001 BTC at 100,000 USD = 50,001 USD.
        vm.prank(trader);
        vm.expectRevert(abi.encodeWithSelector(IPropAccount.OrderTooLarge.selector, uint256(50_001e6), uint256(50_000e6)));
        acct.placeOrder(0, true, PX, 0.50001e8, false, GTC);

        // Exactly the limit is allowed.
        vm.prank(trader);
        acct.placeOrder(0, true, PX, 0.5e8, false, GTC);
    }

    function test_place_leverageTooHigh() public {
        activate();
        // 5x of 100,000 USD is 500,000 USD; 460,000 open plus 45,000 is over.
        report(START, 460_000e6, 3);
        vm.prank(trader);
        vm.expectRevert(abi.encodeWithSelector(IPropAccount.LeverageTooHigh.selector, uint256(505_000e6), START));
        acct.placeOrder(0, true, PX, 0.45e8, false, GTC);

        // 460,000 plus 40,000 is exactly 5x.
        vm.prank(trader);
        acct.placeOrder(0, true, PX, 0.4e8, false, GTC);
    }

    function test_place_leverageTooHigh_nonPositiveEquity() public {
        IPropAccount.Rules memory r = defaultRules();
        r.maxDrawdownBps = 20_000;
        r.dailyLossBps = 20_000;
        address c2 = makeAddr("c2");
        PropAccount p = newAccount(c2, r);
        reportFor(c2, START, 0, 0);
        p.sync();
        reportFor(c2, 0, 0, 0);
        // Both floors are -100,000 USD, so equity 0 is not a breach; the leverage check refuses it.
        vm.prank(trader);
        vm.expectRevert(abi.encodeWithSelector(IPropAccount.LeverageTooHigh.selector, uint256(10_000e6), int64(0)));
        p.placeOrder(0, true, PX, SZ, false, GTC);
    }

    // --- placeOrder success

    function test_place_success() public {
        activate();
        el1.setHeight(7777);
        arb.setBlock(4242);
        vm.expectEmit(address(acct));
        emit IPropAccount.OrderIntent(1, 5, false, PX, SZ, false, FRONTEND_MARKET, 7777);
        vm.prank(trader);
        uint64 n = acct.placeOrder(5, false, PX, SZ, false, FRONTEND_MARKET);
        assertEq(n, 1);
        assertEq(acct.nextNonce(), 2);

        IPropAccount.Order memory o = acct.order(1);
        assertEq(uint8(o.kind), uint8(IPropAccount.Kind.Order));
        assertEq(o.asset, 5);
        assertFalse(o.isBuy);
        assertFalse(o.reduceOnly);
        assertEq(o.tif, FRONTEND_MARKET);
        assertEq(o.result, 0);
        assertEq(o.limitPx, PX);
        assertEq(o.sz, SZ);
        assertEq(o.oid, 0);
        assertEq(o.filledSz, 0);
        assertEq(o.avgPx, 0);
        assertEq(o.coreHeight, 7777);
        assertEq(o.elysiumBlock, 4242);

        vm.prank(trader);
        assertEq(acct.placeOrder(0, true, PX, SZ, false, GTC), 2);
    }

    function test_place_reduceOnly_skipsChecks() public {
        activate();
        // Stale, halted, breached and over every limit.
        report(10_000e6, 900_000e6, 4);
        el1.setHalted(1);
        el1.setState(2);
        advance(60);
        vm.expectEmit(address(acct));
        emit IPropAccount.OrderIntent(1, 99, false, PX, 100e8, true, FRONTEND_MARKET, uint64(el1.height()));
        vm.prank(trader);
        uint64 n = acct.placeOrder(99, false, PX, 100e8, true, FRONTEND_MARKET);
        assertEq(n, 1);
        assertTrue(acct.order(1).reduceOnly);
        assertEq(acct.order(1).asset, 99);
    }

    // --- fuzz: leverage boundary

    function testFuzz_leverageBoundary(uint64 openNotional, uint64 sz, uint32 lev) public {
        lev = uint32(bound(lev, 1, 10_000));
        openNotional = uint64(bound(openNotional, 0, 2_000_000e6));
        // PX = 1e13, so notional = sz * 1000 in micro-USD; keep it within maxOrderNotional.
        sz = uint64(bound(sz, 1, 50_000e6 / 1000));

        IPropAccount.Rules memory r = defaultRules();
        r.maxLeverageX100 = lev;
        address c2 = makeAddr("fuzzcore");
        PropAccount p = newAccount(c2, r);
        reportFor(c2, START, 0, 0);
        p.sync();
        reportFor(c2, START, openNotional, 1);

        uint256 notional = uint256(PX) * sz / 1e10;
        uint256 total = uint256(openNotional) + notional;
        bool ok = total * 100 <= uint256(uint64(START)) * lev;

        vm.prank(trader);
        if (!ok) {
            vm.expectRevert(abi.encodeWithSelector(IPropAccount.LeverageTooHigh.selector, total, START));
        }
        p.placeOrder(0, true, PX, sz, false, GTC);
        assertEq(p.nextNonce(), ok ? 2 : 1);
    }
}
