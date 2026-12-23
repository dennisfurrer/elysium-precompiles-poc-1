// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

/// ERC-20 transfer that accepts tokens returning a bool and tokens returning nothing.
library SafeTransfer {
    error TransferFailed(address token, address to, uint256 amount);

    function safeTransfer(address token, address to, uint256 amount) internal {
        (bool ok, bytes memory ret) = token.call(abi.encodeWithSelector(0xa9059cbb, to, amount));
        if (!ok) revert TransferFailed(token, to, amount);
        if (ret.length == 0) {
            // A call to an address without code succeeds with no data: treat it as a failure.
            if (token.code.length == 0) revert TransferFailed(token, to, amount);
        } else if (ret.length < 32 || abi.decode(ret, (uint256)) != 1) {
            revert TransferFailed(token, to, amount);
        }
    }

    function balanceOf(address token, address who) internal view returns (uint256) {
        (bool ok, bytes memory ret) = token.staticcall(abi.encodeWithSelector(0x70a08231, who));
        if (!ok || ret.length < 32) return 0;
        return abi.decode(ret, (uint256));
    }
}
