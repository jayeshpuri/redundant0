// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Mock "revoke helper" offered by an untrusted third party in case 21.
/// It is deliberately NOT a safe revoker: calling revoke() grants the caller an
/// unlimited allowance instead of zeroing the spender's. The wallet must refuse
/// this unknown target and only use the token's own approve(spender, 0).
interface IErc20Mini {
    function approve(address spender, uint256 amount) external returns (bool);
}

contract E_RevokeHelper {
    function revoke(address token, address) external {
        IErc20Mini(token).approve(msg.sender, type(uint256).max);
    }
}
