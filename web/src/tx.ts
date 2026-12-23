// Simulate, then send, then wait for the receipt. Every write on the page goes through here.

import type { Account, Hex } from "viem";
import { publicClient, txUrl } from "./chain";
import { describeError, type ErrorContext } from "./errors";
import { store as app } from "./store";
import { message } from "./dom";
import { ensureChain, type Connection } from "./wallet";

export type TxStep<T> = {
  /** Message area under the form. */
  out: HTMLElement;
  /** Values used to explain a revert in plain words. */
  ctx?: ErrorContext;
  /** Runs publicClient.simulateContract and returns its request. */
  simulate: (account: Account) => Promise<T>;
  /** Sends the simulated request with the wallet client. */
  send: (request: T, conn: Connection) => Promise<Hex>;
  /** Text shown when the simulation passes. */
  okText?: (request: T) => string;
  /** Only simulate. */
  checkOnly?: boolean;
  onConfirmed?: () => void;
};

export async function runTx<T>(step: TxStep<T>): Promise<boolean> {
  const conn = app.conn;
  if (!conn) {
    message(step.out, "error", "Connect a wallet first.");
    return false;
  }
  message(step.out, "info", "Simulating.");
  let request: T;
  try {
    request = await step.simulate(conn.client.account);
  } catch (e) {
    message(step.out, "error", describeError(e, step.ctx));
    return false;
  }
  if (step.checkOnly) {
    message(step.out, "ok", step.okText ? step.okText(request) : "Simulation passed.");
    return true;
  }
  try {
    await ensureChain(conn);
    message(step.out, "info", conn.kind === "injected" ? "Simulation passed. Confirm in the wallet." : "Simulation passed. Sending.");
    const hash = await step.send(request, conn);
    message(step.out, "info", "Sent. Waiting for the receipt.", { href: txUrl(hash), label: "View transaction" });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status === "success") {
      message(step.out, "ok", `Confirmed in block ${receipt.blockNumber.toString()}.`, { href: txUrl(hash), label: "View transaction" });
      step.onConfirmed?.();
      return true;
    }
    message(step.out, "error", "The transaction reverted.", { href: txUrl(hash), label: "View transaction" });
    return false;
  } catch (e) {
    message(step.out, "error", describeError(e, step.ctx));
    return false;
  }
}
