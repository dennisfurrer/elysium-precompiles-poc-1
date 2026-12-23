// Values that never change once a contract is deployed: a PropFirm's firm, keeper, ReportedState
// and payout token, and a PropAccount's keeper. Read once and kept.

import type { Address } from "viem";
import { propAccountAbi } from "../../abi/IPropAccount";
import { propFirmAbi } from "../../abi/IPropFirm";
import { publicClient } from "../../chain";

export type FirmRoles = { firm: Address; keeper: Address; accountState: Address; payoutToken: Address };

const firmCache = new Map<string, Promise<FirmRoles>>();
const keeperCache = new Map<string, Promise<Address>>();

export function firmRoles(propFirm: Address): Promise<FirmRoles> {
  const key = propFirm.toLowerCase();
  let p = firmCache.get(key);
  if (!p) {
    const r = publicClient.readContract.bind(publicClient);
    p = Promise.all([
      r({ address: propFirm, abi: propFirmAbi, functionName: "firm" }),
      r({ address: propFirm, abi: propFirmAbi, functionName: "keeper" }),
      r({ address: propFirm, abi: propFirmAbi, functionName: "accountState" }),
      r({ address: propFirm, abi: propFirmAbi, functionName: "payoutToken" }),
    ])
      .then(([firm, keeper, accountState, payoutToken]) => ({ firm, keeper, accountState, payoutToken }))
      .catch((e: unknown) => {
        firmCache.delete(key);
        throw e;
      });
    firmCache.set(key, p);
  }
  return p;
}

export function accountKeeper(account: Address): Promise<Address> {
  const key = account.toLowerCase();
  let p = keeperCache.get(key);
  if (!p) {
    p = publicClient.readContract({ address: account, abi: propAccountAbi, functionName: "keeper" }).catch((e: unknown) => {
      keeperCache.delete(key);
      throw e;
    });
    keeperCache.set(key, p);
  }
  return p;
}
