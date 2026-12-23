import "./styles/tokens.css";
import "./styles/shell.css";
import { getAddress, isAddress } from "viem";
import { blockUrl, deployed, publicClient } from "./chain";
import { formatInt } from "./decimal";
import { h, setText } from "./dom";
import { loadAssetCtxs, loadMeta, loadMids } from "./hl";
import { readAccount, readEl1Status, readFirm, readOrders, readSummary } from "./reads";
import { buildPages } from "./shell/layout";
import { buildTopbar } from "./shell/topbar";
import { at, emit, on, readHash, setAccount, setDesk, setMode, store } from "./store";
import { introSeen } from "./walk/intro";
import { openWalkthrough } from "./walk/walk";

function mount(): void {
  const hash = readHash();
  if (hash.desk) setDesk(hash.desk);
  if (hash.account && isAddress(hash.account, { strict: false })) store.account = getAddress(hash.account);

  const root = document.getElementById("app");
  if (!root) return;
  root.replaceChildren(buildTopbar(), replayStrip(), buildPages());
  startPolling();
}

/** Shown while the page reads a past block. */
function replayStrip(): HTMLElement {
  const block = h("a", { class: "link num", target: "_blank", rel: "noreferrer" }, "-");
  const time = h("span", { class: "num" }, "-");
  const el = h(
    "div",
    { class: "replay-strip", hidden: true },
    h("b", null, "Replay"),
    h("span", null, "Contracts read at block "),
    block,
    time,
    h("span", { style: "flex:1" }),
    h("button", { class: "btn small", type: "button", onclick: () => setMode({ kind: "live" }) }, "Back to live"),
  );
  on("mode", () => {
    const m = store.mode;
    el.hidden = m.kind !== "replay";
    document.documentElement.style.setProperty("--strip-h", m.kind === "replay" ? "33px" : "0px");
    if (m.kind === "replay") {
      setText(block, formatInt(m.block));
      block.setAttribute("href", blockUrl(m.block));
      setText(time, new Date(m.timeMs).toISOString().replace("T", " ").slice(0, 19) + " UTC");
    }
  });
  return el;
}

// --- polling

/** Bumped on every desk, account or mode change: reads started before it are dropped. */
let gen = 0;
on(["desk", "account", "mode"], () => {
  gen++;
  void refreshAll();
});

const firstLine = (e: unknown): string => (e instanceof Error ? (e.message.split("\n")[0] ?? "error") : String(e));

async function refreshEl1(): Promise<void> {
  const g = gen;
  try {
    const [s, head] = await Promise.all([readEl1Status(at()), publicClient.getBlockNumber({ cacheTime: 0 })]);
    if (g !== gen) return;
    store.el1 = s;
    store.head = head;
    store.el1Error = null;
    store.el1ReadAt = Date.now();
  } catch (e) {
    if (g !== gen) return;
    store.el1Error = firstLine(e);
  }
  emit("el1");
}

async function refreshData(): Promise<void> {
  const g = gen;
  const account = store.account;
  if (!account) return;
  try {
    const data = await readAccount(account, at());
    const orders = await readOrders(account, data.nextNonce, at());
    if (g !== gen || account !== store.account) return;
    store.data = data;
    store.orders = orders;
    store.dataError = null;
  } catch (e) {
    if (g !== gen) return;
    store.dataError = firstLine(e);
  }
  emit("data");
}

async function refreshAccounts(): Promise<void> {
  const g = gen;
  const desk = store.desk;
  try {
    const firm = await readFirm(desk.propFirm, at());
    const list = await Promise.all(firm.accounts.map((a) => readSummary(a, deployed.payoutToken, at())));
    if (g !== gen || desk !== store.desk) return;
    store.accounts = list;
    emit("accounts");
    if (!store.account && list.length && store.mode.kind === "live") {
      const active = [...list].reverse().find((a) => a.status === 1);
      setAccount((active ?? list[list.length - 1]!).address);
    }
  } catch {
    // the account list keeps its last value
  }
}

async function refreshMarket(): Promise<void> {
  const desk = store.desk;
  try {
    if (!store.meta) {
      const meta = await loadMeta(desk.hl);
      if (desk !== store.desk) return;
      store.meta = meta;
      emit("meta");
    }
    if (store.mode.kind === "replay") return;
    const [mids, ctxs] = await Promise.all([loadMids(desk.hl), loadAssetCtxs(desk.hl)]);
    if (desk !== store.desk) return;
    store.mids = mids;
    store.ctxs = ctxs;
    emit("mids");
  } catch {
    // markets keep their last values
  }
}

async function refreshAll(): Promise<void> {
  await Promise.all([refreshEl1(), refreshData(), refreshAccounts(), refreshMarket()]);
}

function every(ms: number, fn: () => Promise<void>): void {
  let busy = false;
  setInterval(() => {
    if (busy || store.mode.kind === "replay" || document.hidden) return;
    busy = true;
    void fn().finally(() => (busy = false));
  }, ms);
}

function startPolling(): void {
  void refreshAll();
  every(1000, refreshEl1);
  every(2000, refreshData);
  every(3000, refreshMarket);
  every(6000, refreshAccounts);
}

mount();
// a first visit opens the introduction once the page has drawn
if (!introSeen()) setTimeout(() => openWalkthrough("intro"), 300);
