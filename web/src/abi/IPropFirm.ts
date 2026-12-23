// Generated from contracts/src/interfaces/IPropFirm.sol with:
// forge inspect src/interfaces/IPropFirm.sol:IPropFirm abi --json

export const propFirmAbi = [
  {
    "type": "function",
    "name": "accountCount",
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
    "name": "accountOfCore",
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
        "type": "address",
        "internalType": "address"
      }
    ],
    "stateMutability": "view"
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
    "name": "accountsOf",
    "inputs": [
      {
        "name": "trader",
        "type": "address",
        "internalType": "address"
      }
    ],
    "outputs": [
      {
        "name": "",
        "type": "address[]",
        "internalType": "address[]"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "allAccounts",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "address[]",
        "internalType": "address[]"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "createAccount",
    "inputs": [
      {
        "name": "trader",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "coreAccount",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "rules",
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
      },
      {
        "name": "assets",
        "type": "uint32[]",
        "internalType": "uint32[]"
      }
    ],
    "outputs": [
      {
        "name": "account",
        "type": "address",
        "internalType": "address"
      }
    ],
    "stateMutability": "nonpayable"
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
    "type": "event",
    "name": "AccountCreated",
    "inputs": [
      {
        "name": "account",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      },
      {
        "name": "trader",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      },
      {
        "name": "coreAccount",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      }
    ],
    "anonymous": false
  },
  {
    "type": "error",
    "name": "CoreAccountTaken",
    "inputs": [
      {
        "name": "coreAccount",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "account",
        "type": "address",
        "internalType": "address"
      }
    ]
  },
  {
    "type": "error",
    "name": "NotFirm",
    "inputs": []
  }
] as const;
