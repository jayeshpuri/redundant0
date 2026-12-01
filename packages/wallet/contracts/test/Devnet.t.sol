// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {MockUSDC} from "../src/MockUSDC.sol";
import {WETH9} from "../src/WETH9.sol";
import {LocalSwapFactory, LocalSwapRouter} from "../src/LocalSwap.sol";
import {MockVault} from "../src/MockVault.sol";

/// Cheatcodes without forge-std (the devnet project has no dependencies).
interface Vm {
    function sign(uint256 privateKey, bytes32 digest) external returns (uint8 v, bytes32 r, bytes32 s);
    function addr(uint256 privateKey) external returns (address);
    function prank(address sender) external;
    function deal(address who, uint256 amount) external;
    function expectRevert(bytes calldata revertData) external;
    function warp(uint256 timestamp) external;
}

contract DevnetTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    MockUSDC usdc;
    WETH9 weth;
    LocalSwapRouter router;
    MockVault vault;
    uint256 constant ALICE_KEY = 0xA11CE;
    address alice;

    receive() external payable {}

    function setUp() public {
        vm.warp(1_700_000_000);
        usdc = new MockUSDC(1_000_000);
        weth = new WETH9();
        router = new LocalSwapRouter(address(new LocalSwapFactory()), address(weth));
        vault = new MockVault(address(usdc), "Mock Vault USDC", "mvUSDC");
        alice = vm.addr(ALICE_KEY);
        vm.deal(address(this), 1_000 ether);
        weth.deposit{value: 100 ether}();
        usdc.approve(address(router), type(uint256).max);
        weth.approve(address(router), type(uint256).max);
        router.addLiquidity(address(usdc), address(weth), 200_000e6, 100 ether, 0, 0, address(this), block.timestamp);
    }

    function testQuoteMatchesConstantProductWithFee() public view {
        address[] memory path = new address[](2);
        path[0] = address(usdc);
        path[1] = address(weth);
        uint256 out = router.getAmountsOut(2_000e6, path)[1];
        // 2,000 USDC into a 200,000 / 100 pool: just under 1 ETH after the 0.3% fee.
        require(out > 0.98 ether && out < 0.99 ether, "quote");
    }

    function testSwapTokensForEthRespectsMinOut() public {
        usdc.transfer(alice, 2_000e6);
        address[] memory path = new address[](2);
        path[0] = address(usdc);
        path[1] = address(weth);
        uint256 quoted = router.getAmountsOut(2_000e6, path)[1];
        vm.prank(alice);
        usdc.approve(address(router), 2_000e6);
        vm.prank(alice);
        vm.expectRevert(bytes("insufficient output amount"));
        router.swapExactTokensForETH(2_000e6, quoted + 1, path, alice, block.timestamp);
        vm.prank(alice);
        router.swapExactTokensForETH(2_000e6, quoted, path, alice, block.timestamp);
        require(alice.balance == quoted, "eth out");
        require(usdc.balanceOf(alice) == 0, "usdc in");
    }

    function testSwapEthForTokens() public {
        address[] memory path = new address[](2);
        path[0] = address(weth);
        path[1] = address(usdc);
        uint256 before = usdc.balanceOf(alice);
        router.swapExactETHForTokens{value: 1 ether}(0, path, alice, block.timestamp);
        require(usdc.balanceOf(alice) - before > 1_900e6, "usdc out");
    }

    function testTransferWithAuthorizationOnceOnly() public {
        usdc.transfer(alice, 10e6);
        bytes32 nonce = keccak256("n1");
        bytes32 structHash = keccak256(
            abi.encode(usdc.TRANSFER_WITH_AUTHORIZATION_TYPEHASH(), alice, address(this), 1e6, 0, block.timestamp + 60, nonce)
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", usdc.DOMAIN_SEPARATOR(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(ALICE_KEY, digest);
        uint256 before = usdc.balanceOf(address(this));
        usdc.transferWithAuthorization(alice, address(this), 1e6, 0, block.timestamp + 60, nonce, v, r, s);
        require(usdc.balanceOf(address(this)) - before == 1e6, "settled");
        vm.expectRevert(bytes("authorization used"));
        usdc.transferWithAuthorization(alice, address(this), 1e6, 0, block.timestamp + 60, nonce, v, r, s);
    }

    function testVaultDepositYieldWithdraw() public {
        usdc.approve(address(vault), type(uint256).max);
        uint256 shares = vault.deposit(1_000e6, address(this));
        require(shares == 1_000e6, "first deposit 1:1");
        vault.addYield(100e6);
        require(vault.maxWithdraw(address(this)) == 1_100e6, "yield accrued");
        uint256 assets = vault.redeem(shares, address(this), address(this));
        require(assets == 1_100e6, "redeemed with yield");
    }
}
