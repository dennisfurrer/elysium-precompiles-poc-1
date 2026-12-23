// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {IPropAccount} from "./IPropAccount.sol";
import {IAccountState} from "./IAccountState.sol";

/// Creates and lists a firm's PropAccounts. One HyperCore account backs at most one PropAccount.
interface IPropFirm {
    event AccountCreated(address indexed account, address indexed trader, address indexed coreAccount);

    error NotFirm();
    error CoreAccountTaken(address coreAccount, address account);

    function firm() external view returns (address);
    function keeper() external view returns (address);
    function accountState() external view returns (IAccountState);
    function payoutToken() external view returns (address);

    function createAccount(
        address trader,
        address coreAccount,
        IPropAccount.Rules calldata rules,
        uint32[] calldata assets
    ) external returns (address account);

    function accountCount() external view returns (uint256);
    function allAccounts() external view returns (address[] memory);
    function accountsOf(address trader) external view returns (address[] memory);
    function accountOfCore(address coreAccount) external view returns (address);
}
