// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

interface IUniswapV3PoolMint {
    function mint(address recipient, int24 tickLower, int24 tickUpper, uint128 amount, bytes calldata data)
        external
        returns (uint256 amount0, uint256 amount1);
    function token0() external view returns (address);
    function token1() external view returns (address);
    function tickSpacing() external view returns (int24);
}

interface IERC20Pay {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @notice Local-devnet helper: adds full-range liquidity to a real Uniswap V3
/// pool (no NonfungiblePositionManager needed). The caller approves this
/// contract for both tokens; the position belongs to the caller. Only the pool
/// being minted into may call the callback, and only during that mint.
contract V3Liquidity {
    address private active;
    address private payer;

    function addFullRange(address pool, uint128 liquidity) external returns (uint256 amount0, uint256 amount1) {
        require(active == address(0), "busy");
        int24 spacing = IUniswapV3PoolMint(pool).tickSpacing();
        int24 maxTick = (887272 / spacing) * spacing;
        active = pool;
        payer = msg.sender;
        (amount0, amount1) = IUniswapV3PoolMint(pool).mint(msg.sender, -maxTick, maxTick, liquidity, "");
        active = address(0);
        payer = address(0);
    }

    function uniswapV3MintCallback(uint256 owed0, uint256 owed1, bytes calldata) external {
        require(msg.sender == active && active != address(0), "not the active pool");
        if (owed0 > 0) require(IERC20Pay(IUniswapV3PoolMint(msg.sender).token0()).transferFrom(payer, msg.sender, owed0), "pay0");
        if (owed1 > 0) require(IERC20Pay(IUniswapV3PoolMint(msg.sender).token1()).transferFrom(payer, msg.sender, owed1), "pay1");
    }
}
