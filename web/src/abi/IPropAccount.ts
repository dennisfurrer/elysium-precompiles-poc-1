// Generated from contracts/src/interfaces/IPropAccount.sol with:
// forge inspect src/interfaces/IPropAccount.sol:IPropAccount abi --json
// plus TransferFailed from SafeTransfer, which PropAccount reverts with when a payout transfer fails.

export const propAccountAbi = [
  {
    "type": "error",
    "name": "TransferFailed",
    "inputs": [
      { "name": "token", "type": "address", "internalType": "address" },
      { "name": "to", "type": "address", "internalType": "address" },
      { "name": "amount", "type": "uint256", "internalType": "uint256" }
    ]
  },
  {
    "type": "function",
    "name": "accountState",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "address",
        "internalType": "contract IAccountState"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "allowed",
    "inputs": [
      {
        "name": "asset",
        "type": "uint32",
        "internalType": "uint32"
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
    "name": "allowedAssets",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint32[]",
        "internalType": "uint32[]"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "cancelOrder",
    "inputs": [
      {
        "name": "asset",
        "type": "uint32",
        "internalType": "uint32"
      },
      {
        "name": "oid",
        "type": "uint64",
        "internalType": "uint64"
      }
    ],
    "outputs": [
      {
        "name": "nonce",
        "type": "uint64",
        "internalType": "uint64"
      }
    ],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "closeReason",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint8",
        "internalType": "uint8"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "confirmClosed",
    "inputs": [],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "coreAccount",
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
    "name": "dailyFloor",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "int64",
        "internalType": "int64"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "day",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint64",
        "internalType": "uint64"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "dayStartEquity",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "int64",
        "internalType": "int64"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "firm",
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
    "name": "floor",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "int64",
        "internalType": "int64"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "freshness",
    "inputs": [],
    "outputs": [
      {
        "name": "fresh",
        "type": "bool",
        "internalType": "bool"
      },
      {
        "name": "coreState",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "halted",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "coreAgeMs",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "stateAgeMs",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "snap",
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
    "type": "function",
    "name": "halt",
    "inputs": [],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "keeper",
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
    "name": "nextNonce",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint64",
        "internalType": "uint64"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "nextUnreported",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint64",
        "internalType": "uint64"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "order",
    "inputs": [
      {
        "name": "nonce",
        "type": "uint64",
        "internalType": "uint64"
      }
    ],
    "outputs": [
      {
        "name": "",
        "type": "tuple",
        "internalType": "struct IPropAccount.Order",
        "components": [
          {
            "name": "kind",
            "type": "uint8",
            "internalType": "enum IPropAccount.Kind"
          },
          {
            "name": "asset",
            "type": "uint32",
            "internalType": "uint32"
          },
          {
            "name": "isBuy",
            "type": "bool",
            "internalType": "bool"
          },
          {
            "name": "reduceOnly",
            "type": "bool",
            "internalType": "bool"
          },
          {
            "name": "tif",
            "type": "uint8",
            "internalType": "uint8"
          },
          {
            "name": "result",
            "type": "uint8",
            "internalType": "uint8"
          },
          {
            "name": "limitPx",
            "type": "uint64",
            "internalType": "uint64"
          },
          {
            "name": "sz",
            "type": "uint64",
            "internalType": "uint64"
          },
          {
            "name": "oid",
            "type": "uint64",
            "internalType": "uint64"
          },
          {
            "name": "filledSz",
            "type": "uint64",
            "internalType": "uint64"
          },
          {
            "name": "avgPx",
            "type": "uint64",
            "internalType": "uint64"
          },
          {
            "name": "coreHeight",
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
    "type": "function",
    "name": "orders",
    "inputs": [
      {
        "name": "from",
        "type": "uint64",
        "internalType": "uint64"
      },
      {
        "name": "to",
        "type": "uint64",
        "internalType": "uint64"
      }
    ],
    "outputs": [
      {
        "name": "",
        "type": "tuple[]",
        "internalType": "struct IPropAccount.Order[]",
        "components": [
          {
            "name": "kind",
            "type": "uint8",
            "internalType": "enum IPropAccount.Kind"
          },
          {
            "name": "asset",
            "type": "uint32",
            "internalType": "uint32"
          },
          {
            "name": "isBuy",
            "type": "bool",
            "internalType": "bool"
          },
          {
            "name": "reduceOnly",
            "type": "bool",
            "internalType": "bool"
          },
          {
            "name": "tif",
            "type": "uint8",
            "internalType": "uint8"
          },
          {
            "name": "result",
            "type": "uint8",
            "internalType": "uint8"
          },
          {
            "name": "limitPx",
            "type": "uint64",
            "internalType": "uint64"
          },
          {
            "name": "sz",
            "type": "uint64",
            "internalType": "uint64"
          },
          {
            "name": "oid",
            "type": "uint64",
            "internalType": "uint64"
          },
          {
            "name": "filledSz",
            "type": "uint64",
            "internalType": "uint64"
          },
          {
            "name": "avgPx",
            "type": "uint64",
            "internalType": "uint64"
          },
          {
            "name": "coreHeight",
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
    "type": "function",
    "name": "owed",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "paidOut",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "passed",
    "inputs": [],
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
    "name": "payoutToken",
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
    "name": "placeOrder",
    "inputs": [
      {
        "name": "asset",
        "type": "uint32",
        "internalType": "uint32"
      },
      {
        "name": "isBuy",
        "type": "bool",
        "internalType": "bool"
      },
      {
        "name": "limitPx",
        "type": "uint64",
        "internalType": "uint64"
      },
      {
        "name": "sz",
        "type": "uint64",
        "internalType": "uint64"
      },
      {
        "name": "reduceOnly",
        "type": "bool",
        "internalType": "bool"
      },
      {
        "name": "tif",
        "type": "uint8",
        "internalType": "uint8"
      }
    ],
    "outputs": [
      {
        "name": "nonce",
        "type": "uint64",
        "internalType": "uint64"
      }
    ],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "reportResult",
    "inputs": [
      {
        "name": "nonce",
        "type": "uint64",
        "internalType": "uint64"
      },
      {
        "name": "result",
        "type": "uint8",
        "internalType": "uint8"
      },
      {
        "name": "oid",
        "type": "uint64",
        "internalType": "uint64"
      },
      {
        "name": "filledSz",
        "type": "uint64",
        "internalType": "uint64"
      },
      {
        "name": "avgPx",
        "type": "uint64",
        "internalType": "uint64"
      },
      {
        "name": "note",
        "type": "string",
        "internalType": "string"
      }
    ],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "requestPayout",
    "inputs": [],
    "outputs": [
      {
        "name": "amount",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "rules",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "tuple",
        "internalType": "struct IPropAccount.Rules",
        "components": [
          {
            "name": "maxLeverageX100",
            "type": "uint32",
            "internalType": "uint32"
          },
          {
            "name": "maxDrawdownBps",
            "type": "uint16",
            "internalType": "uint16"
          },
          {
            "name": "dailyLossBps",
            "type": "uint16",
            "internalType": "uint16"
          },
          {
            "name": "profitTargetBps",
            "type": "uint16",
            "internalType": "uint16"
          },
          {
            "name": "profitShareBps",
            "type": "uint16",
            "internalType": "uint16"
          },
          {
            "name": "maxOrderNotional",
            "type": "uint64",
            "internalType": "uint64"
          },
          {
            "name": "maxCoreAgeMs",
            "type": "uint32",
            "internalType": "uint32"
          },
          {
            "name": "maxStateAgeMs",
            "type": "uint32",
            "internalType": "uint32"
          }
        ]
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "startEquity",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "int64",
        "internalType": "int64"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "status",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint8",
        "internalType": "enum IPropAccount.Status"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "sync",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint8",
        "internalType": "enum IPropAccount.Status"
      }
    ],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "target",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "int64",
        "internalType": "int64"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "trader",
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
    "name": "withdrawEscrow",
    "inputs": [
      {
        "name": "amount",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "event",
    "name": "Activated",
    "inputs": [
      {
        "name": "startEquity",
        "type": "int64",
        "indexed": false,
        "internalType": "int64"
      },
      {
        "name": "coreHeight",
        "type": "uint64",
        "indexed": false,
        "internalType": "uint64"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "CancelIntent",
    "inputs": [
      {
        "name": "nonce",
        "type": "uint64",
        "indexed": true,
        "internalType": "uint64"
      },
      {
        "name": "asset",
        "type": "uint32",
        "indexed": false,
        "internalType": "uint32"
      },
      {
        "name": "oid",
        "type": "uint64",
        "indexed": false,
        "internalType": "uint64"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "CloseAll",
    "inputs": [
      {
        "name": "nonce",
        "type": "uint64",
        "indexed": true,
        "internalType": "uint64"
      },
      {
        "name": "reason",
        "type": "uint8",
        "indexed": false,
        "internalType": "uint8"
      },
      {
        "name": "equity",
        "type": "int64",
        "indexed": false,
        "internalType": "int64"
      },
      {
        "name": "coreHeight",
        "type": "uint64",
        "indexed": false,
        "internalType": "uint64"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "Closed",
    "inputs": [
      {
        "name": "equity",
        "type": "int64",
        "indexed": false,
        "internalType": "int64"
      },
      {
        "name": "coreHeight",
        "type": "uint64",
        "indexed": false,
        "internalType": "uint64"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "DayRolled",
    "inputs": [
      {
        "name": "day",
        "type": "uint64",
        "indexed": false,
        "internalType": "uint64"
      },
      {
        "name": "dayStartEquity",
        "type": "int64",
        "indexed": false,
        "internalType": "int64"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "EscrowWithdrawn",
    "inputs": [
      {
        "name": "firm",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      },
      {
        "name": "amount",
        "type": "uint256",
        "indexed": false,
        "internalType": "uint256"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "OrderIntent",
    "inputs": [
      {
        "name": "nonce",
        "type": "uint64",
        "indexed": true,
        "internalType": "uint64"
      },
      {
        "name": "asset",
        "type": "uint32",
        "indexed": false,
        "internalType": "uint32"
      },
      {
        "name": "isBuy",
        "type": "bool",
        "indexed": false,
        "internalType": "bool"
      },
      {
        "name": "limitPx",
        "type": "uint64",
        "indexed": false,
        "internalType": "uint64"
      },
      {
        "name": "sz",
        "type": "uint64",
        "indexed": false,
        "internalType": "uint64"
      },
      {
        "name": "reduceOnly",
        "type": "bool",
        "indexed": false,
        "internalType": "bool"
      },
      {
        "name": "tif",
        "type": "uint8",
        "indexed": false,
        "internalType": "uint8"
      },
      {
        "name": "coreHeight",
        "type": "uint64",
        "indexed": false,
        "internalType": "uint64"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "OrderResult",
    "inputs": [
      {
        "name": "nonce",
        "type": "uint64",
        "indexed": true,
        "internalType": "uint64"
      },
      {
        "name": "result",
        "type": "uint8",
        "indexed": false,
        "internalType": "uint8"
      },
      {
        "name": "oid",
        "type": "uint64",
        "indexed": false,
        "internalType": "uint64"
      },
      {
        "name": "filledSz",
        "type": "uint64",
        "indexed": false,
        "internalType": "uint64"
      },
      {
        "name": "avgPx",
        "type": "uint64",
        "indexed": false,
        "internalType": "uint64"
      },
      {
        "name": "note",
        "type": "string",
        "indexed": false,
        "internalType": "string"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "PaidOut",
    "inputs": [
      {
        "name": "trader",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      },
      {
        "name": "amount",
        "type": "uint256",
        "indexed": false,
        "internalType": "uint256"
      },
      {
        "name": "equity",
        "type": "int64",
        "indexed": false,
        "internalType": "int64"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "Passed",
    "inputs": [
      {
        "name": "equity",
        "type": "int64",
        "indexed": false,
        "internalType": "int64"
      },
      {
        "name": "coreHeight",
        "type": "uint64",
        "indexed": false,
        "internalType": "uint64"
      }
    ],
    "anonymous": false
  },
  {
    "type": "error",
    "name": "AlreadyReported",
    "inputs": [
      {
        "name": "nonce",
        "type": "uint64",
        "internalType": "uint64"
      }
    ]
  },
  {
    "type": "error",
    "name": "AssetNotAllowed",
    "inputs": [
      {
        "name": "asset",
        "type": "uint32",
        "internalType": "uint32"
      }
    ]
  },
  {
    "type": "error",
    "name": "BadOrder",
    "inputs": []
  },
  {
    "type": "error",
    "name": "BadResult",
    "inputs": [
      {
        "name": "result",
        "type": "uint8",
        "internalType": "uint8"
      }
    ]
  },
  {
    "type": "error",
    "name": "BadTif",
    "inputs": [
      {
        "name": "tif",
        "type": "uint8",
        "internalType": "uint8"
      }
    ]
  },
  {
    "type": "error",
    "name": "Breached",
    "inputs": [
      {
        "name": "equity",
        "type": "int64",
        "internalType": "int64"
      },
      {
        "name": "floor",
        "type": "int64",
        "internalType": "int64"
      }
    ]
  },
  {
    "type": "error",
    "name": "LeverageTooHigh",
    "inputs": [
      {
        "name": "notional",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "equity",
        "type": "int64",
        "internalType": "int64"
      }
    ]
  },
  {
    "type": "error",
    "name": "NotFirm",
    "inputs": []
  },
  {
    "type": "error",
    "name": "NotFlat",
    "inputs": [
      {
        "name": "notional",
        "type": "uint64",
        "internalType": "uint64"
      },
      {
        "name": "positions",
        "type": "uint32",
        "internalType": "uint32"
      }
    ]
  },
  {
    "type": "error",
    "name": "NotFresh",
    "inputs": [
      {
        "name": "coreState",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "halted",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "coreAgeMs",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "stateAgeMs",
        "type": "uint256",
        "internalType": "uint256"
      }
    ]
  },
  {
    "type": "error",
    "name": "NotKeeper",
    "inputs": []
  },
  {
    "type": "error",
    "name": "NotPassed",
    "inputs": []
  },
  {
    "type": "error",
    "name": "NotTrader",
    "inputs": []
  },
  {
    "type": "error",
    "name": "NothingOwed",
    "inputs": []
  },
  {
    "type": "error",
    "name": "OrderTooLarge",
    "inputs": [
      {
        "name": "notional",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "max",
        "type": "uint256",
        "internalType": "uint256"
      }
    ]
  },
  {
    "type": "error",
    "name": "UnknownNonce",
    "inputs": [
      {
        "name": "nonce",
        "type": "uint64",
        "internalType": "uint64"
      }
    ]
  },
  {
    "type": "error",
    "name": "WrongStatus",
    "inputs": [
      {
        "name": "status",
        "type": "uint8",
        "internalType": "enum IPropAccount.Status"
      }
    ]
  }
] as const;
