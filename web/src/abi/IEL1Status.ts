// Generated from contracts/src/interfaces/IEL1Status.sol with:
// forge inspect src/interfaces/IEL1Status.sol:IEL1Status abi --json

export const el1StatusAbi = [
  {
    "type": "function",
    "name": "status",
    "inputs": [],
    "outputs": [
      {
        "name": "state",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "halted",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "changedAt",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "height",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "timeMs",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "blocksSinceUpdate",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "ageMs",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "last",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  }
] as const;
