// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {DemoToken} from "../src/DemoToken.sol";
import {MockAggregator} from "../src/MockAggregator.sol";
import {V3Liquidity} from "../src/V3Liquidity.sol";

interface Vm {
    function prank(address sender) external;
    function expectRevert(bytes calldata revertData) external;
    function warp(uint256 timestamp) external;
}

/// Devnet buy-any-token contracts: the misbehaving demo tokens must misbehave
/// exactly as the wallet's safety checks expect, and the helpers must be safe.
contract TradingTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address constant POOL = address(0xB001);
    address constant BUYER = address(0xB0B);

    function testNormalTokenMovesFreely() public {
        DemoToken token = new DemoToken("Demo Meme Coin", "MEME", 0, 0, 1_000 ether);
        token.setPool(POOL, true);
        token.transfer(POOL, 100 ether);
        vm.prank(POOL);
        token.transfer(BUYER, 10 ether);
        vm.prank(BUYER);
        token.transfer(POOL, 10 ether);
        require(token.balanceOf(POOL) == 100 ether, "round trip");
    }

    function testHoneypotAllowsBuysButNotSells() public {
        DemoToken token = new DemoToken("Demo Honeypot", "TRAP", 1, 0, 1_000 ether);
        token.setPool(POOL, true);
        token.transfer(POOL, 100 ether); // owner is exempt: liquidity can be added
        vm.prank(POOL);
        token.transfer(BUYER, 10 ether); // buy
        require(token.balanceOf(BUYER) == 10 ether, "bought");
        vm.prank(BUYER);
        vm.expectRevert(bytes("DemoToken: sells are disabled"));
        token.transfer(POOL, 1 ether); // sell
    }

    function testBuyTaxGoesToOwnerAndSellsAreUntaxed() public {
        DemoToken token = new DemoToken("Demo Buy Tax", "TAX", 2, 1_000, 1_000 ether);
        token.setPool(POOL, true);
        token.transfer(POOL, 100 ether);
        uint256 ownerBefore = token.balanceOf(address(this));
        vm.prank(POOL);
        token.transfer(BUYER, 10 ether);
        require(token.balanceOf(BUYER) == 9 ether, "10% buy tax");
        require(token.balanceOf(address(this)) == ownerBefore + 1 ether, "tax to owner");
        vm.prank(BUYER);
        token.transfer(POOL, 9 ether);
        require(token.balanceOf(POOL) == 90 ether + 9 ether, "sell untaxed");
    }

    function testOnlyOwnerConfiguresTokens() public {
        DemoToken token = new DemoToken("Demo Honeypot", "TRAP", 1, 0, 1 ether);
        vm.prank(BUYER);
        vm.expectRevert(bytes("owner"));
        token.setPool(POOL, true);
        vm.expectRevert(bytes("mode"));
        new DemoToken("x", "x", 3, 0, 1);
    }

    function testLiquidityCallbackRejectsStrangers() public {
        V3Liquidity helper = new V3Liquidity();
        vm.expectRevert(bytes("not the active pool"));
        helper.uniswapV3MintCallback(1, 1, "");
    }

    function testAggregatorReportsAndGoesStale() public {
        vm.warp(1_700_000_000);
        MockAggregator feed = new MockAggregator(8, "ETH / USD", 2_000e8);
        (, int256 answer,, uint256 updatedAt,) = feed.latestRoundData();
        require(answer == 2_000e8 && updatedAt == 1_700_000_000, "fresh");
        feed.setUpdatedAt(1);
        (,,, updatedAt,) = feed.latestRoundData();
        require(updatedAt == 1, "stale");
        vm.prank(BUYER);
        vm.expectRevert(bytes("owner"));
        feed.setAnswer(1);
    }
}
