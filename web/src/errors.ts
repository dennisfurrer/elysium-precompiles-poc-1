// Turns contract reverts and wallet errors into plain sentences.

import { BaseError, ContractFunctionRevertedError } from "viem";
import { formatDecimal, formatInt, formatUsd } from "./decimal";
import { STATUS_NAMES, el1StateName } from "./format";

export type ErrorContext = {
  maxCoreAgeMs?: bigint;
  maxStateAgeMs?: bigint;
  maxLeverageX100?: bigint;
  assetName?: (id: number) => string;
};

type Decoded = { errorName: string; args: readonly unknown[] };

function decodedRevert(e: unknown): Decoded | null {
  if (!(e instanceof BaseError)) return null;
  const revert = e.walk((err) => err instanceof ContractFunctionRevertedError);
  if (revert instanceof ContractFunctionRevertedError && revert.data) {
    return { errorName: revert.data.errorName, args: revert.data.args ?? [] };
  }
  return null;
}

const big = (v: unknown): bigint => (typeof v === "bigint" ? v : BigInt(Number(v ?? 0)));

export function describeRevert(d: Decoded, ctx: ErrorContext): string {
  const a = d.args;
  switch (d.errorName) {
    case "NotFresh": {
      const [state, halted, coreAge, stateAge] = [big(a[0]), big(a[1]), big(a[2]), big(a[3])];
      const parts: string[] = [];
      if (state !== 0n) parts.push(`EL1Read state is ${el1StateName(state)}, orders need Fresh`);
      if (halted !== 0n) parts.push("EL1Read reports HyperCore halted");
      if (ctx.maxCoreAgeMs !== undefined && coreAge > ctx.maxCoreAgeMs) {
        parts.push(`EL1Read age ${formatInt(coreAge)} ms, limit ${formatInt(ctx.maxCoreAgeMs)} ms`);
      }
      if (ctx.maxStateAgeMs !== undefined && stateAge > ctx.maxStateAgeMs) {
        parts.push(`account snapshot age ${formatInt(stateAge)} ms, limit ${formatInt(ctx.maxStateAgeMs)} ms`);
      }
      if (parts.length === 0) {
        parts.push(
          `no account snapshot yet, or a limit was crossed (EL1Read age ${formatInt(coreAge)} ms, snapshot age ${formatInt(stateAge)} ms)`,
        );
      }
      return `HyperCore data too old: ${parts.join("; ")}.`;
    }
    case "Breached":
      return `Equity ${formatUsd(big(a[0]))} is at or below the floor ${formatUsd(big(a[1]))}. The account can only reduce positions; anyone can call sync() to start closing it.`;
    case "LeverageTooHigh": {
      const lim = ctx.maxLeverageX100 !== undefined ? `, limit ${formatDecimal(ctx.maxLeverageX100, 2)}x` : "";
      return `Leverage too high: notional ${formatUsd(big(a[0]))} against equity ${formatUsd(big(a[1]))}${lim}.`;
    }
    case "OrderTooLarge":
      return `Order too large: notional ${formatUsd(big(a[0]))}, limit ${formatUsd(big(a[1]))} per order.`;
    case "AssetNotAllowed": {
      const id = Number(a[0]);
      const name = ctx.assetName ? ctx.assetName(id) : `asset ${id}`;
      return `${name} (asset ${id}) is not allowed on this account.`;
    }
    case "WrongStatus":
      return `Account status is ${STATUS_NAMES[Number(a[0])] ?? String(a[0])}; this action needs a different status.`;
    case "BadTif":
      return `Time in force ${String(a[0])} is not valid (1 Alo, 2 Gtc, 3 Ioc, 4 FrontendMarket).`;
    case "BadOrder":
      return "Size and limit price must both be above zero.";
    case "NotTrader":
      return "The connected address is not this account's trader.";
    case "NotFirm":
      return "The connected address is not the firm.";
    case "NotKeeper":
      return "The connected address is not the keeper.";
    case "NotFlat":
      return `Account is not flat: ${formatInt(big(a[1]))} open positions, notional ${formatUsd(big(a[0]))}. Close all positions first.`;
    case "NothingOwed":
      return "Nothing is owed to the trader right now.";
    case "NotPassed":
      return "The evaluation has not passed yet: equity has not reached the profit target.";
    case "CoreAccountTaken":
      return `HyperCore account ${String(a[0])} already backs prop account ${String(a[1])}.`;
    case "TransferFailed":
      return `The payout token refused the transfer of ${formatUsd(big(a[2]))} to ${String(a[1])}.`;
    case "UnknownNonce":
      return `No order with nonce ${String(a[0])}.`;
    default:
      return `${d.errorName}(${a.map((x) => String(x)).join(", ")})`;
  }
}

/** Plain-words message for any error thrown by a simulation, a wallet or a send. */
export function describeError(e: unknown, ctx: ErrorContext = {}): string {
  const d = decodedRevert(e);
  if (d) return describeRevert(d, ctx);
  if (e instanceof BaseError) {
    const rejected = e.walk((err) => (err as { code?: unknown }).code === 4001);
    if (rejected) return "Request rejected in the wallet.";
    if (/insufficient funds/i.test(e.message)) return "Not enough HYPE to pay for gas.";
    return e.shortMessage || e.message;
  }
  if (e instanceof Error) return e.message;
  return String(e);
}

