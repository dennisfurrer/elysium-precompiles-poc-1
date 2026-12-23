// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Test} from "forge-std/Test.sol";
import {MockEL1Status, MockArbSys} from "./Mocks.sol";
import {TestUSDC} from "../../src/TestUSDC.sol";
import {ReportedState} from "../../src/ReportedState.sol";
import {PropFirm} from "../../src/PropFirm.sol";
import {PropAccount} from "../../src/PropAccount.sol";
import {IPropAccount} from "../../src/interfaces/IPropAccount.sol";

/// Shared setup: mocks at 0xe15 and 0x64, a token, a ReportedState, a PropFirm and one account.
abstract contract Base is Test {
    MockEL1Status internal constant el1 = MockEL1Status(address(0xe15));
    MockArbSys internal constant arb = MockArbSys(address(0x64));

    uint256 internal constant T0 = 1_766_300_000; // seconds
    uint256 internal constant HEIGHT0 = 5000;
    uint256 internal constant BLOCK0 = 777;
    int64 internal constant START = 100_000e6; // 100,000 USD

    address internal firm = makeAddr("firm");
    address internal trader = makeAddr("trader");
    address internal keeper = makeAddr("keeper");
    address internal core = makeAddr("core");
    address internal stranger = makeAddr("stranger");

    /// Block time in seconds, kept here because via_ir may reuse block.timestamp across vm.warp.
    uint256 internal nowSec;

    TestUSDC internal token;
    ReportedState internal rs;
    PropFirm internal propFirm;
    PropAccount internal acct;

    function setUp() public virtual {
        nowSec = T0;
        vm.warp(nowSec);
        vm.etch(address(0xe15), address(new MockEL1Status()).code);
        vm.etch(address(0x64), address(new MockArbSys()).code);
        el1.setHeight(HEIGHT0);
        el1.setTimeMs(nowMs());
        el1.setAgeMs(300);
        arb.setBlock(BLOCK0);

        token = new TestUSDC();
        rs = new ReportedState(address(this));
        rs.setReporter(keeper, true);
        propFirm = new PropFirm(firm, keeper, rs, address(token));
        acct = newAccount(core, defaultRules());
    }

    function defaultRules() internal pure returns (IPropAccount.Rules memory) {
        return IPropAccount.Rules({
            maxLeverageX100: 500,
            maxDrawdownBps: 1000,
            dailyLossBps: 500,
            profitTargetBps: 800,
            profitShareBps: 8000,
            maxOrderNotional: 50_000e6,
            maxCoreAgeMs: 2000,
            maxStateAgeMs: 10_000
        });
    }

    function defaultAssets() internal pure returns (uint32[] memory a) {
        a = new uint32[](3);
        a[0] = 0;
        a[1] = 1;
        a[2] = 5;
    }

    function newAccount(address coreAccount, IPropAccount.Rules memory r) internal returns (PropAccount) {
        vm.prank(firm);
        return PropAccount(propFirm.createAccount(trader, coreAccount, r, defaultAssets()));
    }

    function nowMs() internal view returns (uint64) {
        return uint64(nowSec * 1000);
    }

    function report(int64 equity, uint64 notional, uint32 positions) internal {
        reportFor(core, equity, notional, positions);
    }

    function reportFor(address coreAccount, int64 equity, uint64 notional, uint32 positions) internal {
        vm.prank(keeper);
        rs.report(coreAccount, equity, notional, positions, nowMs());
    }

    function activate() internal {
        report(START, 0, 0);
        acct.sync();
        assertEq(uint8(acct.status()), uint8(IPropAccount.Status.Active));
    }

    /// Moves block time and EL1Read's time forward together.
    function advance(uint256 secs) internal {
        nowSec += secs;
        vm.warp(nowSec);
        el1.setTimeMs(nowMs());
        el1.setHeight(el1.height() + secs * 10);
    }

    function fund(address to, uint256 amount) internal {
        token.mint(to, amount);
    }
}
