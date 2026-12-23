// Firm panel "firm-accounts": every account of the selected desk. Clicking a row opens the
// account on the Trade page. The firm wallet can halt an Active or Pending account and withdraw
// the escrow of a Closed one.

import "./firm.css";
import type { Address } from "viem";
import { propAccountAbi } from "../../abi/IPropAccount";
import { publicClient } from "../../chain";
import { formatUsd } from "../../decimal";
import { clear, clearMessage, h } from "../../dom";
import type { PanelHandle } from "../../shell/panel";
import { setPage } from "../../shell/layout";
import { isReplay, on, setAccount, store } from "../../store";
import { runTx } from "../../tx";
import { firmRoles, type FirmRoles } from "../acct/roles";
import { REPLAY_NOTE, addrLink, coreLink, empty, isMe, same, statusPill } from "../acct/ui";

export function mount(p: PanelHandle): void {
  const out = h("div", { class: "msg fa-msg" });
  const note = h("p", { class: "note fa-note" });
  const view = h("div", { class: "fa-view" });
  p.body.classList.add("fa-body");
  p.body.append(note, out, view);

  let roles: FirmRoles | null = null;
  let lastSig = "";

  const act = (fn: "halt" | "withdrawEscrow", account: Address, amount: bigint, btn: HTMLButtonElement) => {
    if (isReplay()) return;
    btn.disabled = true;
    console.log(fn, { account, amount: amount.toString() });
    const done = () => (btn.disabled = false);
    if (fn === "halt") {
      void runTx({
        out,
        simulate: async (from) => (await publicClient.simulateContract({ account: from, address: account, abi: propAccountAbi, functionName: "halt" })).request,
        send: (req, conn) => conn.client.writeContract(req),
      }).finally(done);
    } else {
      void runTx({
        out,
        simulate: async (from) =>
          (await publicClient.simulateContract({ account: from, address: account, abi: propAccountAbi, functionName: "withdrawEscrow", args: [amount] })).request,
        send: (req, conn) => conn.client.writeContract(req),
      }).finally(done);
    }
  };

  const render = () => {
    const list = store.accounts;
    const replay = isReplay();
    const isFirm = !!roles && isMe(roles.firm);
    p.setSub(`${list.length} on ${store.desk.name}`);
    note.className = replay ? "note fa-note ro-note" : "note fa-note";
    note.textContent = replay
      ? REPLAY_NOTE
      : isFirm
        ? "Click a row to open the account on the Trade page. As the firm you can halt an account or withdraw the escrow of a closed one."
        : "Click a row to open the account on the Trade page. Halt and escrow actions need the firm's wallet.";
    const sig = JSON.stringify(
      [list, store.account, replay, isFirm, store.desk.id, store.desk.venue],
      (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v),
    );
    if (sig === lastSig) return;
    lastSig = sig;
    if (list.length === 0) {
      clear(view, empty("No accounts on this desk yet. Create one with the form."));
      return;
    }
    const head = ["#", "Account", "Status", "Trader", "Core account", "Start equity", "Equity", "Escrow"];
    if (isFirm) head.push("");
    const rows = list
      .map((a, i) => ({ a, n: i + 1 }))
      .reverse()
      .map(({ a, n }) => {
        const cells: HTMLElement[] = [
          h("td", { class: "num faint" }, String(n)),
          h("td", null, addrLink(a.address)),
          h("td", null, statusPill(a.status, a.closeReason)),
          h("td", null, addrLink(a.trader)),
          h("td", null, coreLink(a.coreAccount)),
          h("td", { class: "r num" }, a.status === 0 ? "-" : formatUsd(a.startEquity)),
          h("td", { class: "r num" }, a.snap.asOfMs === 0n ? "-" : formatUsd(a.snap.equity)),
          h("td", { class: "r num" }, formatUsd(a.escrow)),
        ];
        if (isFirm) {
          const actions = h("td", { class: "r fa-actions" });
          if (a.status === 0 || a.status === 1) {
            const b = h("button", { class: "btn small danger", type: "button", disabled: replay, title: "Start closing this account: cancel every order and close every position" }, "Halt");
            b.addEventListener("click", (e) => {
              e.stopPropagation();
              act("halt", a.address, 0n, b);
            });
            actions.append(b);
          }
          if (a.status === 3 && a.escrow > 0n) {
            const b = h("button", { class: "btn small", type: "button", disabled: replay, title: `Send the whole escrow (${formatUsd(a.escrow)}) back to the firm` }, "Withdraw escrow");
            b.addEventListener("click", (e) => {
              e.stopPropagation();
              act("withdrawEscrow", a.address, a.escrow, b);
            });
            actions.append(b);
          }
          cells.push(actions);
        }
        const tr = h("tr", { class: `click${same(a.address, store.account) ? " sel" : ""}`, title: "Open on the Trade page", "data-walk": `account-${a.address.toLowerCase()}` }, cells);
        tr.addEventListener("click", (e) => {
          if ((e.target as HTMLElement).closest("a, button")) return;
          setAccount(a.address);
          setPage("trade");
        });
        return tr;
      });
    clear(
      view,
      h(
        "table",
        { class: "table fa-table" },
        h("thead", null, h("tr", null, head.map((t, i) => h("th", { class: i >= 5 && i <= 7 ? "r" : "" }, t)))),
        h("tbody", null, rows),
      ),
    );
  };

  const loadRoles = async () => {
    roles = null;
    try {
      roles = await firmRoles(store.desk.propFirm);
    } catch {
      roles = null;
    }
    render();
  };

  on("desk", () => {
    clearMessage(out);
    lastSig = "";
    void loadRoles();
  });
  on(["accounts", "account", "conn", "mode"], render);
  render();
  void loadRoles();
}
