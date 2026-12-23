// Collects every event of the demo accounts and their firms from the chain, grouped by
// transaction, into scripts/out/txs.json. Run: node --experimental-strip-types scripts/collect-txs.ts
import { createPublicClient, http, decodeEventLog, decodeFunctionData, type Address, type Hex } from "viem";
import { writeFileSync, mkdirSync } from "node:fs";
import { propAccountAbi } from "../src/abi/IPropAccount.ts";
import { propFirmAbi } from "../src/abi/IPropFirm.ts";
import { reportedStateAbi } from "../src/abi/IReportedState.ts";

const client = createPublicClient({ transport: http("https://testnet-rpc.elysium.kinetiq.xyz") });
const targets: { name: string; address: Address; from: bigint }[] = [
  { name: "firm1", address: "0xc77c4c5D33c02279c5dC4259332DdA4705F62c9B", from: 37516749n },
  { name: "firm2", address: "0xFCBC7C538ffcE7b65e89fb0B1BE4B6C6BEB28BDc", from: 37516749n },
  { name: "acct1", address: "0x7C4572c0C90d9a8513856687D4cf64F9c25F121F", from: 37516749n },
  { name: "acct2", address: "0xb8a46451fb4089ba1d71f7b3f23e1215CA688Cd3", from: 37516749n },
  { name: "acct3", address: "0xf29f2949d629F37581710634Df81Fa068ECd66b2", from: 37516749n },
];
const abis = [propAccountAbi, propFirmAbi, reportedStateAbi] as const;
const head = await client.getBlockNumber();
const byTx = new Map<Hex, { block: bigint; events: { target: string; name: string; args: unknown }[] }>();
for (const t of targets) {
  for (let a = t.from; a <= head; a += 2000n) {
    const b = a + 1999n > head ? head : a + 1999n;
    const logs = await client.getLogs({ address: t.address, fromBlock: a, toBlock: b });
    for (const l of logs) {
      let name = l.topics[0] ?? "?";
      let args: unknown = null;
      for (const abi of abis) {
        try {
          const d = decodeEventLog({ abi, data: l.data, topics: l.topics });
          name = d.eventName;
          args = d.args;
          break;
        } catch {}
      }
      const e = byTx.get(l.transactionHash!) ?? { block: l.blockNumber!, events: [] };
      e.events.push({ target: t.name, name, args });
      byTx.set(l.transactionHash!, e);
    }
  }
}
const out = [];
for (const [hash, e] of [...byTx].sort((x, y) => Number(x[1].block - y[1].block))) {
  const tx = await client.getTransaction({ hash });
  let fn = tx.input.slice(0, 10);
  for (const abi of abis) {
    try { fn = decodeFunctionData({ abi, data: tx.input }).functionName; break; } catch {}
  }
  out.push({ hash, block: e.block, from: tx.from, to: tx.to, fn, events: e.events });
}
mkdirSync("scripts/out", { recursive: true });
writeFileSync("scripts/out/txs.json", JSON.stringify(out, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2));
for (const o of out) console.log(o.block, o.hash.slice(0, 12), o.fn, o.from.slice(0, 8), o.events.map((e) => `${e.target}.${e.name}`).join(","));
