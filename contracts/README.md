# Prop accounts: contracts

Foundry project. Solidity 0.8.37, via_ir, optimizer 200. Behaviour is specified in `../SPEC.md`; the interfaces in `src/interfaces/` are the ABI the keeper and the web page use.

| Contract | What it does |
|---|---|
| `PropFirm` | Creates and lists a firm's PropAccounts; one HyperCore account backs at most one |
| `PropAccount` | Checks the firm's rules before each order intent, closes the account when a floor is broken, pays the trader's share from an escrow |
| `ReportedState` | Account state posted by the keeper, recorded with EL1Read's `status()` height, until EL1Read account reads are switched on |
| `TestUSDC` | 6-decimal payout token for testnet |

## Commands

```sh
forge build
forge test
PRIVATE_KEY=0x... KEEPER=0x... forge script script/Deploy.s.sol --rpc-url https://testnet-rpc.elysium.kinetiq.xyz --broadcast --slow --gas-estimate-multiplier 150
PRIVATE_KEY=0x... FIRM=0x... TRADER=0x... CORE_ACCOUNT=0x... forge script script/CreateAccount.s.sol --rpc-url https://testnet-rpc.elysium.kinetiq.xyz --broadcast --slow --gas-estimate-multiplier 150
```

Verify on Conduit's Sourcify:

```sh
forge verify-contract --watch --rpc-url https://testnet-rpc.elysium.kinetiq.xyz --verifier sourcify --verifier-url https://contracts.conduit.xyz <address> src/PropFirm.sol:PropFirm
```

Deployed addresses: `deployments/elysium-testnet.json`.
