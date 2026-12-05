// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @notice Pre-trade safety probe. Never deployed: the wallet runs it inside a
/// single `eth_call` with a state override that puts this runtime code at the
/// user's own address, so it trades with the user's real balances, address and
/// allowances, and nothing is ever broadcast. In one call it
///   1. quotes the buy (QuoterV2), buys through the signed router,
///   2. measures what actually arrived (catches buy taxes / fee-on-transfer),
///   3. quotes selling all of it back, sells it back, and measures again
///      (catches honeypots that block sells and sell taxes).
/// The node discards every state change when the call returns.
contract TradeProbe {
    struct Result {
        bool buyOk;
        bytes buyError;
        uint256 quotedBuy;
        uint256 received;
        bool sellOk;
        bytes sellError;
        uint256 quotedSell;
        uint256 soldBack;
    }

    struct Trade {
        address router;
        bool router02; // true: SwapRouter02 (no deadline in ExactInputParams); false: SwapRouter
        address quoter; // QuoterV2
        bytes buyPath;
        bytes sellPath;
        address tokenIn; // token spent (WETH when nativeIn)
        address tokenOut; // token bought
        uint256 amountIn;
        bool nativeIn;
    }

    function probe(Trade calldata t) external returns (Result memory r) {
        r.quotedBuy = _quote(t.quoter, t.buyPath, t.amountIn);
        uint256 outBefore = _balance(t.tokenOut);
        if (!t.nativeIn && !_approve(t.tokenIn, t.router, t.amountIn)) {
            r.buyError = bytes("approve of the spent token failed");
            return r;
        }
        (r.buyOk, r.buyError) = _swap(t.router, t.router02, t.buyPath, t.amountIn, t.nativeIn ? t.amountIn : 0);
        if (!r.buyOk) return r;
        uint256 outAfter = _balance(t.tokenOut);
        r.received = outAfter > outBefore ? outAfter - outBefore : 0;
        if (r.received == 0) return r;
        _sellBack(t, r);
    }

    function _sellBack(Trade calldata t, Result memory r) private {
        r.quotedSell = _quote(t.quoter, t.sellPath, r.received);
        uint256 inBefore = _balance(t.tokenIn);
        if (!_approve(t.tokenOut, t.router, r.received)) {
            r.sellError = bytes("approve of the bought token failed");
            return;
        }
        (r.sellOk, r.sellError) = _swap(t.router, t.router02, t.sellPath, r.received, 0);
        if (r.sellOk) {
            uint256 inAfter = _balance(t.tokenIn);
            r.soldBack = inAfter > inBefore ? inAfter - inBefore : 0;
        }
    }

    function _quote(address quoter, bytes calldata path, uint256 amountIn) private returns (uint256) {
        (bool ok, bytes memory data) =
            quoter.call(abi.encodeWithSignature("quoteExactInput(bytes,uint256)", path, amountIn));
        if (!ok || data.length < 32) return 0;
        return abi.decode(data, (uint256));
    }

    function _swap(address router, bool router02, bytes calldata path, uint256 amountIn, uint256 value)
        private
        returns (bool ok, bytes memory data)
    {
        bytes memory call_ = router02
            ? abi.encodeWithSignature(
                "exactInput((bytes,address,uint256,uint256))", _Params02({path: path, recipient: address(this), amountIn: amountIn, amountOutMinimum: 0})
            )
            : abi.encodeWithSignature(
                "exactInput((bytes,address,uint256,uint256,uint256))",
                _Params({path: path, recipient: address(this), deadline: block.timestamp, amountIn: amountIn, amountOutMinimum: 0})
            );
        (ok, data) = router.call{value: value}(call_);
        if (ok) data = "";
    }

    struct _Params {
        bytes path;
        address recipient;
        uint256 deadline;
        uint256 amountIn;
        uint256 amountOutMinimum;
    }

    struct _Params02 {
        bytes path;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
    }

    /// approve that tolerates tokens without a bool return and tokens that
    /// require resetting a non-zero allowance first.
    function _approve(address token, address spender, uint256 amount) private returns (bool) {
        if (_tryApprove(token, spender, amount)) return true;
        return _tryApprove(token, spender, 0) && _tryApprove(token, spender, amount);
    }

    function _tryApprove(address token, address spender, uint256 amount) private returns (bool) {
        (bool ok, bytes memory data) = token.call(abi.encodeWithSignature("approve(address,uint256)", spender, amount));
        return ok && (data.length == 0 || (data.length >= 32 && abi.decode(data, (bool))));
    }

    function _balance(address token) private view returns (uint256) {
        (bool ok, bytes memory data) = token.staticcall(abi.encodeWithSignature("balanceOf(address)", address(this)));
        if (!ok || data.length < 32) return 0;
        return abi.decode(data, (uint256));
    }

    receive() external payable {}
}
