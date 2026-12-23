// Contract reads. Every read goes through the public client, which batches calls made in the
// same tick into one Multicall3 request. Each read takes an optional block number: the
// walkthrough reads the contracts as they were at a past transaction's block.

import type { Address } from "viem";
import { el1StatusAbi } from "./abi/IEL1Status";
import { propAccountAbi } from "./abi/IPropAccount";
import { propFirmAbi } from "./abi/IPropFirm";
import { erc20Abi } from "./abi/erc20";
import { EL1_STATUS, publicClient } from "./chain";

export type El1Status = {
  state: bigint;
  halted: bigint;
  changedAt: bigint;
  height: bigint;
  timeMs: bigint;
  blocksSinceUpdate: bigint;
  ageMs: bigint;
  last: bigint;
};

/** `{ blockNumber }` for a past block, nothing for the latest. */
export const atBlock = (at?: bigint): { blockNumber?: bigint } => (at === undefined ? {} : { blockNumber: at });

export async function readEl1Status(at?: bigint): Promise<El1Status> {
  const r = await publicClient.readContract({ address: EL1_STATUS, abi: el1StatusAbi, functionName: "status", ...atBlock(at) });
  const [state, halted, changedAt, height, timeMs, blocksSinceUpdate, ageMs, last] = r;
  return { state, halted, changedAt, height, timeMs, blocksSinceUpdate, ageMs, last };
}

export type Snapshot = {
  equity: bigint;
  notional: bigint;
  positions: number;
  asOfMs: bigint;
  coreHeight: bigint;
  coreTimeMs: bigint;
  elysiumBlock: bigint;
};

export type Freshness = {
  fresh: boolean;
  coreState: bigint;
  halted: bigint;
  coreAgeMs: bigint;
  stateAgeMs: bigint;
  snap: Snapshot;
};

export type Rules = {
  maxLeverageX100: number;
  maxDrawdownBps: number;
  dailyLossBps: number;
  profitTargetBps: number;
  profitShareBps: number;
  maxOrderNotional: bigint;
  maxCoreAgeMs: number;
  maxStateAgeMs: number;
};

export type Order = {
  nonce: bigint;
  kind: number;
  asset: number;
  isBuy: boolean;
  reduceOnly: boolean;
  tif: number;
  result: number;
  limitPx: bigint;
  sz: bigint;
  oid: bigint;
  filledSz: bigint;
  avgPx: bigint;
  coreHeight: bigint;
  elysiumBlock: bigint;
};

export async function readFreshness(account: Address, at?: bigint): Promise<Freshness> {
  const [fresh, coreState, halted, coreAgeMs, stateAgeMs, snap] = await publicClient.readContract({
    address: account,
    abi: propAccountAbi,
    functionName: "freshness",
    ...atBlock(at),
  });
  return { fresh, coreState, halted, coreAgeMs, stateAgeMs, snap: { ...snap } };
}

export type AccountData = {
  address: Address;
  status: number;
  startEquity: bigint;
  dayStartEquity: bigint;
  floor: bigint;
  dailyFloor: bigint;
  target: bigint;
  owed: bigint;
  paidOut: bigint;
  passed: boolean;
  closeReason: number;
  rules: Rules;
  allowedAssets: number[];
  trader: Address;
  firm: Address;
  coreAccount: Address;
  payoutToken: Address;
  nextNonce: bigint;
  escrow: bigint;
  freshness: Freshness;
};

const acc = <F extends string>(address: Address, functionName: F, at?: bigint) =>
  ({ address, abi: propAccountAbi, functionName, ...atBlock(at) }) as const;

export async function readAccount(address: Address, at?: bigint): Promise<AccountData> {
  const b = atBlock(at);
  const r = publicClient.readContract.bind(publicClient);
  const [
    status,
    startEquity,
    dayStartEquity,
    floor,
    dailyFloor,
    target,
    owed,
    paidOut,
    passed,
    closeReason,
    rules,
    allowedAssets,
    trader,
    firm,
    coreAccount,
    payoutToken,
    nextNonce,
    freshness,
  ] = await Promise.all([
    r(acc(address, "status", at)),
    r(acc(address, "startEquity", at)),
    r(acc(address, "dayStartEquity", at)),
    r(acc(address, "floor", at)),
    r(acc(address, "dailyFloor", at)),
    r(acc(address, "target", at)),
    r(acc(address, "owed", at)),
    r(acc(address, "paidOut", at)),
    r(acc(address, "passed", at)),
    r(acc(address, "closeReason", at)),
    r(acc(address, "rules", at)),
    r(acc(address, "allowedAssets", at)),
    r(acc(address, "trader", at)),
    r(acc(address, "firm", at)),
    r(acc(address, "coreAccount", at)),
    r(acc(address, "payoutToken", at)),
    r(acc(address, "nextNonce", at)),
    readFreshness(address, at),
  ]);
  const escrow = await publicClient.readContract({ address: payoutToken, abi: erc20Abi, functionName: "balanceOf", args: [address], ...b });
  return {
    address,
    status,
    startEquity,
    dayStartEquity,
    floor,
    dailyFloor,
    target,
    owed,
    paidOut,
    passed,
    closeReason,
    rules: { ...rules },
    allowedAssets: [...allowedAssets],
    trader,
    firm,
    coreAccount,
    payoutToken,
    nextNonce,
    escrow,
    freshness,
  };
}

/** Summary for the firm list. */
export type AccountSummary = {
  address: Address;
  status: number;
  startEquity: bigint;
  trader: Address;
  coreAccount: Address;
  closeReason: number;
  escrow: bigint;
  snap: Snapshot;
};

export async function readSummary(address: Address, payoutToken: Address, at?: bigint): Promise<AccountSummary> {
  const r = publicClient.readContract.bind(publicClient);
  const [status, startEquity, trader, coreAccount, closeReason, fr, escrow] = await Promise.all([
    r(acc(address, "status", at)),
    r(acc(address, "startEquity", at)),
    r(acc(address, "trader", at)),
    r(acc(address, "coreAccount", at)),
    r(acc(address, "closeReason", at)),
    readFreshness(address, at),
    r({ address: payoutToken, abi: erc20Abi, functionName: "balanceOf", args: [address], ...atBlock(at) }),
  ]);
  return { address, status, startEquity, trader, coreAccount, closeReason, escrow, snap: fr.snap };
}

const MAX_ORDERS = 200n;

/** Orders newest first, at most the last 200. */
export async function readOrders(address: Address, nextNonce: bigint, at?: bigint): Promise<Order[]> {
  if (nextNonce <= 1n) return [];
  const from = nextNonce - 1n > MAX_ORDERS ? nextNonce - MAX_ORDERS : 1n;
  const list = await publicClient.readContract({ ...acc(address, "orders", at), args: [from, nextNonce] });
  return list.map((o, i) => ({ ...o, nonce: from + BigInt(i) })).reverse();
}

export async function readFirm(propFirm: Address, at?: bigint): Promise<{ firm: Address; keeper: Address; accounts: readonly Address[] }> {
  const r = publicClient.readContract.bind(publicClient);
  const b = atBlock(at);
  const [firm, keeper, accounts] = await Promise.all([
    r({ address: propFirm, abi: propFirmAbi, functionName: "firm", ...b }),
    r({ address: propFirm, abi: propFirmAbi, functionName: "keeper", ...b }),
    r({ address: propFirm, abi: propFirmAbi, functionName: "allAccounts", ...b }),
  ]);
  return { firm, keeper, accounts };
}

export async function readAccountsOf(propFirm: Address, trader: Address): Promise<readonly Address[]> {
  return publicClient.readContract({ address: propFirm, abi: propFirmAbi, functionName: "accountsOf", args: [trader] });
}

export async function readToken(token: Address, holder: Address | null): Promise<{ owner: Address | null; balance: bigint | null }> {
  const r = publicClient.readContract.bind(publicClient);
  const [owner, balance] = await Promise.all([
    r({ address: token, abi: erc20Abi, functionName: "owner" }).catch(() => null),
    holder ? r({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [holder] }) : Promise.resolve(null),
  ]);
  return { owner, balance };
}
