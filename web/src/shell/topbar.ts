// The top bar: the page and desk switches, the account picker, the status chips (Elysium
// block, EL1Read freshness, the account's state age), the walkthrough button and the wallet.

import { formatEther, type Address } from "viem";
import { addressUrl, publicClient } from "../chain";
import { formatDecimal, formatInt, parseDecimal } from "../decimal";
import { clear, h, setText } from "../dom";
import { describeError } from "../errors";
import { el1StateName, shortAddr, statusName } from "../format";
import { emit, on, setAccount, setDesk, store } from "../store";
import { openWalkthrough } from "../walk/walk";
import {
  burnerKey,
  clearLastWallet,
  connectBurner,
  connectInjected,
  discoverWallets,
  ensureChain,
  lastWallet,
  listWallets,
  type ProviderDetail,
} from "../wallet";
import { currentPage, onPage, setPage, type Page } from "./layout";

export function buildTopbar(): HTMLElement {
  return h(
    "header",
    { class: "topbar" },
    h("a", { class: "wordmark", href: "#" }, h("b", null, "PROP ACCOUNTS"), h("span", { class: "wide-only" }, "Elysium testnet")),
    pageSwitch(),
    deskSwitch(),
    accountPicker(),
    h("div", { class: "spacer" }),
    statusChips(),
    h("button", { class: "btn walk", type: "button", "data-walk": "walk-button", onclick: () => openWalkthrough() }, "Walkthrough"),
    walletMenu(),
  );
}

function seg<T extends string>(options: [T, string][], get: () => T, set: (v: T) => void): { el: HTMLElement; sync: () => void } {
  const buttons = options.map(([v, label]) => {
    const b = h("button", { type: "button", onclick: () => set(v) }, label);
    return [v, b] as const;
  });
  const el = h("div", { class: "seg" }, buttons.map(([, b]) => b));
  const sync = () => buttons.forEach(([v, b]) => b.setAttribute("aria-pressed", String(get() === v)));
  sync();
  return { el, sync };
}

function pageSwitch(): HTMLElement {
  const s = seg<Page>(
    [
      ["trade", "Trade"],
      ["firm", "Firm"],
    ],
    currentPage,
    setPage,
  );
  onPage(s.sync);
  s.el.dataset.walk = "page-switch";
  return s.el;
}

function deskSwitch(): HTMLElement {
  const s = seg<string>(
    store.desks.map((d) => [d.id, d.name]),
    () => store.desk.id,
    setDesk,
  );
  on("desk", s.sync);
  s.el.dataset.walk = "desk-switch";
  return s.el;
}

function accountPicker(): HTMLElement {
  const sel = h("select", { class: "account-pick", "aria-label": "Account", "data-walk": "account-pick" });
  const render = () => {
    const list = store.accounts;
    const options: HTMLOptionElement[] = [h("option", { value: "" }, list.length ? "Pick an account" : "No accounts yet")];
    list.forEach((a, i) => {
      const o = h("option", { value: a.address }, `#${i + 1} ${shortAddr(a.address)} ${statusName(a.status)}`);
      options.push(o);
    });
    if (store.account && !list.some((a) => a.address === store.account)) {
      options.push(h("option", { value: store.account }, shortAddr(store.account)));
    }
    sel.replaceChildren(...options);
    sel.value = store.account ?? "";
  };
  sel.addEventListener("change", () => setAccount(sel.value ? (sel.value as Address) : null));
  on(["accounts", "account", "desk"], render);
  render();
  return sel;
}

function chip(label: string): { el: HTMLElement; value: HTMLElement; tone: (t: "" | "ok" | "warn" | "crit") => void } {
  const value = h("b", null, "-");
  const el = h("span", { class: "chip" }, h("span", { class: "dot" }), label, value);
  return {
    el,
    value,
    tone: (t) => {
      el.classList.remove("ok", "warn", "crit");
      if (t) el.classList.add(t);
    },
  };
}

function statusChips(): HTMLElement {
  const block = chip("Block");
  const el1 = chip("EL1Read");
  const state = chip("State");
  el1.el.title = "EL1Read is an undocumented Elysium precompile that returns HyperCore data. Its behaviour may change.";
  state.el.title = "Age of the account's last reported HyperCore snapshot, measured against EL1Read time.";
  const render = () => {
    const s = store.el1;
    if (s) {
      const b = store.mode.kind === "replay" ? store.mode.block : store.head;
      setText(block.value, b === null ? "-" : formatInt(b));
      block.tone(store.mode.kind === "replay" ? "warn" : "ok");
      const fresh = s.state === 0n;
      setText(el1.value, `${el1StateName(s.state)} ${formatInt(s.ageMs)} ms`);
      el1.tone(fresh ? "ok" : s.state === 1n ? "warn" : "crit");
    } else if (store.el1Error) {
      setText(el1.value, "error");
      el1.tone("crit");
    }
    const d = store.data;
    if (d) {
      const ageMs = d.freshness.stateAgeMs;
      setText(state.value, `${formatDecimal(ageMs / 100n, 1)} s`);
      state.tone(ageMs <= BigInt(d.rules.maxStateAgeMs) ? "ok" : "crit");
      state.el.hidden = false;
    } else {
      state.el.hidden = true;
    }
  };
  on(["el1", "data", "mode"], render);
  render();
  return h("div", { class: "status-chips", "data-walk": "status-chips" }, block.el, el1.el, state.el);
}

function walletMenu(): HTMLElement {
  const connectLabel = () => [h("span", null, "Connect"), h("span", { class: "wide-only" }, " wallet")];
  const button = h("button", { class: "btn wallet-btn", type: "button" }, connectLabel());
  const menu = h("div", { class: "menu", hidden: true });
  const wrap = h("div", { class: "wallet" }, button, menu);
  const balance = h("span", { class: "num" }, "-");
  const err = h("div", { class: "msg" });

  const close = () => (menu.hidden = true);
  button.addEventListener("click", () => {
    menu.hidden = !menu.hidden;
    if (!menu.hidden) render();
  });
  document.addEventListener("click", (e) => {
    if (!wrap.contains(e.target as Node)) close();
  });

  const pick = async (fn: () => Promise<unknown>) => {
    clear(err);
    err.className = "msg";
    try {
      await fn();
      close();
    } catch (e) {
      err.className = "msg msg-error";
      clear(err, describeError(e));
    }
  };

  const watched = new Set<string>();
  const adopt = (d: ProviderDetail, conn: NonNullable<typeof store.conn>) => {
    setConn(conn);
    if (watched.has(d.info.uuid)) return;
    watched.add(d.info.uuid);
    d.provider.on("accountsChanged", (accounts) => {
      if (store.conn?.provider !== d.provider) return;
      if (accounts[0]) void connectInjected(d, true).then((c) => c && setConn(c));
      else setConn(null);
    });
  };

  const useInjected = (d: ProviderDetail) =>
    pick(async () => {
      const conn = await connectInjected(d);
      if (!conn) throw new Error("The wallet returned no account.");
      await ensureChain(conn);
      adopt(d, conn);
    });

  const render = () => {
    const conn = store.conn;
    if (conn) {
      clear(
        menu,
        h("div", { class: "menu-title" }, conn.label),
        h("a", { class: "mono menu-addr", href: addressUrl(conn.address), target: "_blank", rel: "noreferrer" }, conn.address),
        h("div", null, h("span", { class: "dim" }, "Balance "), balance, h("span", { class: "dim" }, " HYPE")),
        conn.kind === "burner" ? h("div", { class: "field-hint" }, "The burner key is stored in this browser's localStorage. Testnet only. Send it HYPE for gas.") : null,
        h(
          "div",
          { class: "menu-actions" },
          h("button", { class: "btn", type: "button", onclick: () => void navigator.clipboard?.writeText(conn.address) }, "Copy address"),
          h(
            "button",
            {
              class: "btn",
              type: "button",
              onclick: () => {
                clearLastWallet();
                setConn(null);
                close();
              },
            },
            "Disconnect",
          ),
        ),
      );
      return;
    }
    const wallets = listWallets();
    clear(
      menu,
      h("div", { class: "menu-title" }, "Connect"),
      wallets.length === 0 ? h("div", { class: "field-hint" }, "No browser wallet found.") : null,
      wallets.map((d) =>
        h(
          "button",
          { class: "menu-item", type: "button", onclick: () => void useInjected(d) },
          d.info.icon ? h("img", { src: d.info.icon, alt: "", width: 20, height: 20 }) : null,
          d.info.name,
        ),
      ),
      h(
        "button",
        { class: "menu-item", type: "button", onclick: () => void pick(async () => setConn(connectBurner())) },
        h("span", { class: "menu-icon" }, "K"),
        burnerKey() ? "Burner key (saved in this browser)" : "Burner key (new)",
      ),
      err,
    );
  };

  const setConn = (c: typeof store.conn) => {
    store.conn = c;
    clear(button, c ? `${c.kind === "burner" ? "Burner " : ""}${shortAddr(c.address)}` : connectLabel());
    button.classList.toggle("connected", !!c);
    emit("conn");
    void refreshBalance();
    if (!menu.hidden) render();
  };

  const refreshBalance = async () => {
    const c = store.conn;
    if (!c) return;
    try {
      const wei = await publicClient.getBalance({ address: c.address });
      setText(balance, formatDecimal(parseDecimal(formatEther(wei), 4), 4, { group: true }));
    } catch {
      setText(balance, "-");
    }
  };
  setInterval(() => void refreshBalance(), 5000);

  discoverWallets(() => {
    if (!menu.hidden) render();
    const last = lastWallet();
    if (!store.conn && last?.startsWith("injected:")) {
      const d = listWallets().find((w) => `injected:${w.info.rdns}` === last);
      if (d) void connectInjected(d, true).then((c) => c && adopt(d, c)).catch(() => undefined);
    }
  });
  if (lastWallet() === "burner" && burnerKey()) setConn(connectBurner());

  return wrap;
}
