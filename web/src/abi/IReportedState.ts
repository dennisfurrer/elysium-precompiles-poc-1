// Generated from contracts/src/interfaces/IReportedState.sol with:
// forge inspect src/interfaces/IReportedState.sol:IReportedState abi --json

export const reportedStateAbi = [
  {
    "type": "function",
    "name": "owner",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "address",
        "internalType": "address"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "report",
    "inputs": [
      {
        "name": "coreAccount",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "equity",
        "type": "int64",
        "internalType": "int64"
      },
      {
        "name": "notional",
        "type": "uint64",
        "internalType": "uint64"
      },
      {
        "name": "positions",
        "type": "uint32",
        "internalType": "uint32"
      },
      {
        "name": "asOfMs",
        "type": "uint64",
        "internalType": "uint64"
      }
    ],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "reporters",
    "inputs": [
      {
        "name": "who",
        "type": "address",
        "internalType": "address"
      }
    ],
    "outputs": [
      {
        "name": "",
        "type": "bool",
        "internalType": "bool"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "setReporter",
    "inputs": [
      {
        "name": "who",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "allowed",
        "type": "bool",
        "internalType": "bool"
      }
    ],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "snapshot",
    "inputs": [
      {
        "name": "coreAccount",
        "type": "address",
        "internalType": "address"
      }
    ],
    "outputs": [
      {
        "name": "",
        "type": "tuple",
        "internalType": "struct IAccountState.Snapshot",
        "components": [
          {
            "name": "equity",
            "type": "int64",
            "internalType": "int64"
          },
          {
            "name": "notional",
            "type": "uint64",
            "internalType": "uint64"
          },
          {
            "name": "positions",
            "type": "uint32",
            "internalType": "uint32"
          },
          {
            "name": "asOfMs",
            "type": "uint64",
            "internalType": "uint64"
          },
          {
            "name": "coreHeight",
            "type": "uint64",
            "internalType": "uint64"
          },
          {
            "name": "coreTimeMs",
            "type": "uint64",
            "internalType": "uint64"
          },
          {
            "name": "elysiumBlock",
            "type": "uint64",
            "internalType": "uint64"
          }
        ]
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "event",
    "name": "Reported",
    "inputs": [
      {
        "name": "coreAccount",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      },
      {
        "name": "equity",
        "type": "int64",
        "indexed": false,
        "internalType": "int64"
      },
      {
        "name": "notional",
        "type": "uint64",
        "indexed": false,
        "internalType": "uint64"
      },
      {
        "name": "positions",
        "type": "uint32",
        "indexed": false,
        "internalType": "uint32"
      },
      {
        "name": "asOfMs",
        "type": "uint64",
        "indexed": false,
        "internalType": "uint64"
      },
      {
        "name": "coreHeight",
        "type": "uint64",
        "indexed": false,
        "internalType": "uint64"
      },
      {
        "name": "coreTimeMs",
        "type": "uint64",
        "indexed": false,
        "internalType": "uint64"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "ReporterSet",
    "inputs": [
      {
        "name": "reporter",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      },
      {
        "name": "allowed",
        "type": "bool",
        "indexed": false,
        "internalType": "bool"
      }
    ],
    "anonymous": false
  },
  {
    "type": "error",
    "name": "FromTheFuture",
    "inputs": [
      {
        "name": "asOfMs",
        "type": "uint64",
        "internalType": "uint64"
      },
      {
        "name": "nowMs",
        "type": "uint256",
        "internalType": "uint256"
      }
    ]
  },
  {
    "type": "error",
    "name": "NotOwner",
    "inputs": []
  },
  {
    "type": "error",
    "name": "NotReporter",
    "inputs": []
  },
  {
    "type": "error",
    "name": "Older",
    "inputs": [
      {
        "name": "asOfMs",
        "type": "uint64",
        "internalType": "uint64"
      },
      {
        "name": "lastAsOfMs",
        "type": "uint64",
        "internalType": "uint64"
      }
    ]
  }
] as const;
