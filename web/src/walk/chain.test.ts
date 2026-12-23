// Checks every walkthrough step against Elysium testnet: loads the transaction with the same
// loader the card uses and prints who sent it, the call, its arguments and its events. Runs only
// with WALK_CHAIN=1, since it reads from the network: WALK_CHAIN=1 pnpm vitest run src/walk/chain.test.ts

import { describe, expect, it } from "vitest";
import deployments from "../deployments.json";
import { loadTx, type TxInfo } from "./decode";
import { SCENARIOS } from "./scenarios";

const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};

describe.skipIf(env.WALK_CHAIN !== "1")("walkthrough against the chain", () => {
  for (const sc of SCENARIOS) {
    it(
      sc.title,
      async () => {
        const desk = deployments.desks.find((d) => d.id === sc.desk)!;
        const ctx = { propFirm: desk.propFirm as `0x${string}`, account: sc.account, assetName: (id: number) => sc.assetNames[id] ?? `#${id}` };
        const lines: string[] = [`== ${sc.title}`];
        const seen = new Map<string, TxInfo>();
        for (const [i, s] of sc.steps.entries()) {
          if (!s.tx) {
            lines.push(`${i + 1}. ${s.title} (summary)`);
            continue;
          }
          const tx = await loadTx(s.tx, ctx);
          seen.set(s.tx, tx);
          lines.push(
            `${i + 1}. ${s.title}`,
            `   ${tx.role} ${tx.contract}.${tx.fn} block ${tx.block} ${tx.time} gas ${tx.gasUsed} fee ${tx.fee} HYPE ${tx.status}`,
            `   args: ${tx.args.map((a) => `${a.label}=${a.value}`).join("; ") || "none"}`,
            ...tx.events.map((e) => `   ${e.name}: ${e.text}`),
          );
          expect(tx.status).toBe("success");
          expect(tx.role).toBe(s.who);
          expect(tx.fn).toBe(s.fn);
        }
        console.log(lines.join("\n"));

        // durations the summaries state, by block time
        const secs = (a: string, b: string) => (seen.get(b)!.timeMs - seen.get(a)!.timeMs) / 1000;
        if (sc.id === "hypercore") {
          expect(secs("0x10e08ae8d8d907cd4918ee1b682325061685454b62c7a30a086533df8b0cfa3c", "0xb5a26b2ea55518278e6c0c5e981181f4156a7b9e307f2c0407c56d67440d6308")).toBe(18);
        }
        if (sc.id === "drawdown") {
          expect(secs("0x86b6cbfe39c546ad080a365ad529f3c001a0a7cdee7f361a4205ad0df759e32f", "0x4b13d651d7d8eecf898c23347fa112de1acff3992e4b29401498b861f1ce8f52")).toBe(24);
        }
      },
      180_000,
    );
  }
});
