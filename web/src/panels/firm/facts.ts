// Firm panel "firm-facts": the selected desk's PropFirm and its roles, the venue in words, the
// number of accounts and the keeper's HYPE balance on Elysium (it pays gas for every report).

import "./firm.css";
import { formatDecimal } from "../../decimal";
import { clear, h, setText } from "../../dom";
import { publicClient } from "../../chain";
import type { PanelHandle } from "../../shell/panel";
import { at, isReplay, on, store } from "../../store";
import { firmRoles, type FirmRoles } from "../acct/roles";
import { addrLink, isMe, kvRow } from "../acct/ui";

const VENUES: Record<string, string> = {
  hypercore: "Real HyperCore account on Hyperliquid testnet. The keeper signs orders as the account's approved agent.",
  paper: "Paper. The keeper simulates fills against Hyperliquid mainnet's order book and reports the simulated account.",
};

/** Wei to HYPE with at most 4 decimals, rounded down. */
function hype(wei: bigint): string {
  const cut = wei - (wei % 10n ** 14n);
  return `${formatDecimal(cut, 18, { group: true })} HYPE`;
}

export function mount(p: PanelHandle): void {
  const propFirm = h("span", null, "-");
  const firm = h("span", null, "-");
  const keeper = h("span", null, "-");
  const state = h("span", null, "-");
  const token = h("span", null, "-");
  const venue = h("p", { class: "note firm-venue" }, "-");
  const venueName = h("span", null, "-");
  const count = h("span", null, "-");
  const balance = h("span", null, "-");
  const role = h("p", { class: "note" });
  const err = h("p", { class: "note warn" });

  p.body.append(
    h(
      "div",
      { class: "firm-facts" },
      h(
        "div",
        { class: "kvg" },
        kvRow("PropFirm", propFirm, "Contract that creates and lists this desk's prop accounts."),
        kvRow("Firm", firm, "The only address that can create accounts, halt them and withdraw escrow."),
        kvRow("Keeper", keeper, "Submits intents to the venue, reports results and account state, and calls sync()."),
        kvRow("ReportedState", state, "Contract the keeper writes each HyperCore account's equity, notional and positions to."),
        kvRow("Payout token", token, "Token the escrow and payouts are paid in (6 decimals, 1 unit = 1 micro-USD)."),
      ),
      h(
        "div",
        { class: "kvg" },
        kvRow("Venue", venueName),
        kvRow("Accounts", count),
        kvRow("Keeper balance", balance, "The keeper's HYPE on Elysium. It pays gas for every report and result."),
      ),
      venue,
      role,
      err,
    ),
  );

  let roles: FirmRoles | null = null;
  let bal: bigint | null = null;
  let gen = 0;

  const render = () => {
    const d = store.desk;
    p.setSub(d.name);
    clear(propFirm, addrLink(d.propFirm));
    setText(venueName, d.venue === "hypercore" ? "HyperCore testnet" : "Paper");
    setText(venue, VENUES[d.venue] ?? d.venue);
    setText(count, String(store.accounts.length));
    if (roles) {
      clear(firm, addrLink(roles.firm));
      clear(keeper, addrLink(roles.keeper));
      clear(state, addrLink(roles.accountState));
      clear(token, addrLink(roles.payoutToken));
    } else {
      [firm, keeper, state, token].forEach((el) => setText(el, "-"));
    }
    setText(balance, bal === null ? "-" : hype(bal));
    if (!roles) setText(role, "");
    else if (!store.conn) setText(role, "Connect the firm's wallet to create accounts, halt them or withdraw escrow.");
    else if (isMe(roles.firm)) setText(role, "The connected wallet is the firm.");
    else if (isMe(roles.keeper)) setText(role, "The connected wallet is the keeper, not the firm.");
    else setText(role, "The connected wallet is not the firm. Firm actions will fail.");
    if (isReplay()) setText(role, "Replay: read only");
  };

  const load = async () => {
    const g = ++gen;
    const desk = store.desk;
    try {
      const r = await firmRoles(desk.propFirm);
      if (g !== gen) return;
      roles = r;
      setText(err, "");
      render();
      const b = await publicClient.getBalance({ address: r.keeper, ...(at() !== undefined ? { blockNumber: at() } : {}) });
      if (g !== gen) return;
      bal = b;
      render();
    } catch (e) {
      if (g !== gen) return;
      setText(err, `Could not read the PropFirm: ${e instanceof Error ? (e.message.split("\n")[0] ?? "") : String(e)}`);
    }
  };

  setInterval(() => {
    if (!isReplay() && !document.hidden && !p.el.closest("[hidden]")) void load();
  }, 15_000);

  on(["desk", "mode"], () => {
    roles = null;
    bal = null;
    render();
    void load();
  });
  on(["accounts", "conn", "account"], render);
  render();
  void load();
}
