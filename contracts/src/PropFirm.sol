// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {IPropFirm} from "./interfaces/IPropFirm.sol";
import {IPropAccount} from "./interfaces/IPropAccount.sol";
import {IAccountState} from "./interfaces/IAccountState.sol";
import {PropAccount} from "./PropAccount.sol";

/// Creates and lists a firm's PropAccounts. One HyperCore account backs at most one PropAccount.
contract PropFirm is IPropFirm {
    address public immutable firm;
    address public immutable keeper;
    IAccountState public immutable accountState;
    address public immutable payoutToken;

    address[] internal _accounts;
    mapping(address => address[]) internal _byTrader;
    mapping(address => address) public accountOfCore;

    // forge-lint: disable-next-item(missing-zero-check)
    constructor(address firm_, address keeper_, IAccountState state_, address payoutToken_) {
        firm = firm_;
        keeper = keeper_;
        accountState = state_;
        payoutToken = payoutToken_;
    }

    function createAccount(
        address trader,
        address coreAccount,
        IPropAccount.Rules calldata rules,
        uint32[] calldata assets
    ) external returns (address account) {
        if (msg.sender != firm) revert NotFirm();
        address existing = accountOfCore[coreAccount];
        if (existing != address(0)) revert CoreAccountTaken(coreAccount, existing);

        account = address(new PropAccount(firm, trader, keeper, coreAccount, accountState, payoutToken, rules, assets));
        accountOfCore[coreAccount] = account;
        _accounts.push(account);
        _byTrader[trader].push(account);
        // The only external call is the creation of the account itself.
        // forge-lint: disable-next-line(reentrancy-events)
        emit AccountCreated(account, trader, coreAccount);
    }

    function accountCount() external view returns (uint256) {
        return _accounts.length;
    }

    function allAccounts() external view returns (address[] memory) {
        return _accounts;
    }

    function accountsOf(address trader) external view returns (address[] memory) {
        return _byTrader[trader];
    }
}
