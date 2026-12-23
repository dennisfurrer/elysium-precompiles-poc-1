// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Test} from "forge-std/Test.sol";
import {TestUSDC} from "../src/TestUSDC.sol";

contract TestUSDCTest is Test {
    TestUSDC internal t;
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");

    function setUp() public {
        t = new TestUSDC();
    }

    function test_metadata() public view {
        assertEq(t.name(), "Test USDC");
        assertEq(t.symbol(), "tUSDC");
        assertEq(t.decimals(), 6);
        assertEq(t.owner(), address(this));
    }

    function test_mint_onlyOwner() public {
        vm.prank(alice);
        vm.expectRevert(TestUSDC.NotOwner.selector);
        t.mint(alice, 1);

        t.mint(alice, 5e6);
        assertEq(t.balanceOf(alice), 5e6);
        assertEq(t.totalSupply(), 5e6);
    }

    function test_mint_zeroAddress() public {
        vm.expectRevert(TestUSDC.ZeroAddress.selector);
        t.mint(address(0), 1);
    }

    function test_transfer() public {
        t.mint(alice, 10);
        vm.prank(alice);
        assertTrue(t.transfer(bob, 4));
        assertEq(t.balanceOf(alice), 6);
        assertEq(t.balanceOf(bob), 4);

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TestUSDC.InsufficientBalance.selector, 6, 7));
        t.transfer(bob, 7);

        vm.prank(alice);
        vm.expectRevert(TestUSDC.ZeroAddress.selector);
        t.transfer(address(0), 1);
    }

    function test_transferFrom() public {
        t.mint(alice, 10);
        vm.prank(alice);
        t.approve(bob, 6);

        vm.prank(bob);
        assertTrue(t.transferFrom(alice, bob, 4));
        assertEq(t.allowance(alice, bob), 2);
        assertEq(t.balanceOf(bob), 4);

        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(TestUSDC.InsufficientAllowance.selector, 2, 3));
        t.transferFrom(alice, bob, 3);
    }

    function test_transferFrom_maxAllowanceNotSpent() public {
        t.mint(alice, 10);
        vm.prank(alice);
        t.approve(bob, type(uint256).max);
        vm.prank(bob);
        t.transferFrom(alice, bob, 10);
        assertEq(t.allowance(alice, bob), type(uint256).max);
    }

    function test_transferOwnership() public {
        vm.prank(alice);
        vm.expectRevert(TestUSDC.NotOwner.selector);
        t.transferOwnership(alice);

        vm.expectRevert(TestUSDC.ZeroAddress.selector);
        t.transferOwnership(address(0));

        vm.expectEmit(address(t));
        emit TestUSDC.OwnershipTransferred(address(this), alice);
        t.transferOwnership(alice);
        assertEq(t.owner(), alice);

        vm.expectRevert(TestUSDC.NotOwner.selector);
        t.mint(alice, 1);
        vm.prank(alice);
        t.mint(alice, 1);
        assertEq(t.balanceOf(alice), 1);
    }
}
