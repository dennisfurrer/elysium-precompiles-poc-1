// Firm panel "firm-create": the form that creates a PropAccount on the selected desk's PropFirm:
// trader, HyperCore account, every rule, and the allowed assets picked from the desk network's
// Hyperliquid metadata. Only the firm address can create accounts.

import "./firm.css";
import { getAddress, isAddress, type Address } from "viem";
import { propFirmAbi } from "../../abi/IPropFirm";
import { publicClient } from "../../chain";
import { parseDecimalExact } from "../../decimal";
import { clear, clearMessage, field, h, message, setText } from "../../dom";
import type { PanelHandle } from "../../shell/panel";
import { isReplay, on, store } from "../../store";
import { runTx } from "../../tx";
import { firmRoles, type FirmRoles } from "../acct/roles";
import { REPLAY_NOTE, isMe } from "../acct/ui";

const DEFAULTS = {
  leverage: "5",
  drawdown: "10",
  daily: "5",
  target: "8",
  share: "80",
  maxOrder: "50000",
  coreAge: "2000",
  stateAge: "10000",
};

type RulesArg = {
  maxLeverageX100: number;
  maxDrawdownBps: number;
  dailyLossBps: number;
  profitTargetBps: number;
  profitShareBps: number;
  maxOrderNotional: bigint;
  maxCoreAgeMs: number;
  maxStateAgeMs: number;
};

function addr(v: string, name: string): Address {
  const s = v.trim();
  if (!isAddress(s, { strict: false })) throw new Error(`${name} is not a valid address.`);
  return getAddress(s);
}

export function mount(p: PanelHandle): void {
  const input = (value: string, attrs: Record<string, unknown> = {}) => h("input", { value, inputmode: "decimal", autocomplete: "off", ...attrs });
  const trader = input("", { placeholder: "0x...", inputmode: "text", spellcheck: false, class: "mono" });
  const core = input("", { placeholder: "0x...", inputmode: "text", spellcheck: false, class: "mono" });
  const leverage = input(DEFAULTS.leverage);
  const drawdown = input(DEFAULTS.drawdown);
  const daily = input(DEFAULTS.daily);
  const target = input(DEFAULTS.target);
  const share = input(DEFAULTS.share);
  const maxOrder = input(DEFAULTS.maxOrder);
  const coreAge = input(DEFAULTS.coreAge, { inputmode: "numeric" });
  const stateAge = input(DEFAULTS.stateAge, { inputmode: "numeric" });
  const out = h("div", { class: "msg" });
  const role = h("p", { class: "note" });
  const coreHint = h("span", { class: "field-hint" });

  const useMe = h(
    "button",
    {
      class: "btn small",
      type: "button",
      onclick: () => {
        if (store.conn) trader.value = store.conn.address;
      },
    },
    "Use connected wallet",
  );

  // --- asset picker
  const chosen = new Set<number>();
  let touched = false;
  const filter = h("input", { placeholder: "Filter assets", autocomplete: "off", spellcheck: false });
  const list = h("div", { class: "fc-assets" });
  const summary = h("div", { class: "field-hint" });

  const renderSummary = () => {
    const names = [...chosen].sort((a, b) => a - b).map((id) => store.meta?.[id]?.name ?? `#${id}`);
    setText(summary, names.length ? `Selected (${names.length}): ${names.join(", ")}` : "No assets selected.");
    list.querySelectorAll<HTMLElement>(".fc-asset").forEach((l) => l.classList.toggle("on", chosen.has(Number(l.dataset.id))));
  };

  const renderAssets = () => {
    const meta = store.meta;
    if (!meta) {
      clear(list, h("span", { class: "faint" }, "Loading assets from Hyperliquid."));
      setText(summary, "");
      return;
    }
    if (!touched && chosen.size === 0) {
      for (const name of ["BTC", "ETH"]) {
        const a = meta.find((m) => m.name === name);
        if (a) chosen.add(a.id);
      }
    }
    const q = filter.value.trim().toUpperCase();
    const shown = meta.filter((a) => !a.isDelisted && (q === "" || a.name.toUpperCase().includes(q)));
    clear(
      list,
      shown.length
        ? shown.map((a) => {
            const b = h(
              "button",
              { type: "button", class: `fc-asset${chosen.has(a.id) ? " on" : ""}`, "data-id": String(a.id), "aria-pressed": String(chosen.has(a.id)) },
              h("span", null, a.name),
              h("span", { class: "num" }, String(a.id)),
            );
            b.addEventListener("click", () => {
              touched = true;
              if (chosen.has(a.id)) chosen.delete(a.id);
              else chosen.add(a.id);
              b.setAttribute("aria-pressed", String(chosen.has(a.id)));
              renderSummary();
            });
            return b;
          })
        : h("span", { class: "faint" }, "No asset matches."),
    );
    renderSummary();
  };
  filter.addEventListener("input", renderAssets);

  const submit = h("button", { class: "btn primary fc-submit", type: "submit" }, "Create account");
  const form = h(
    "form",
    { class: "fc" },
    h("div", { class: "sec-label" }, "Trader and HyperCore account"),
    field("Trader address", trader),
    h("div", { class: "fc-row-end" }, useMe),
    h("label", { class: "field" }, h("span", { class: "field-label" }, "HyperCore account address"), core, coreHint),
    h("div", { class: "sec-label fc-gap" }, "Rules"),
    h(
      "div",
      { class: "fc-grid" },
      field("Max leverage (x)", leverage),
      field("Max drawdown (%)", drawdown),
      field("Daily loss (%)", daily),
      field("Profit target (%)", target, "0 means no evaluation"),
      field("Profit share (%)", share),
      field("Max order (USD)", maxOrder),
      field("Max EL1Read age (ms)", coreAge),
      field("Max state age (ms)", stateAge),
    ),
    h("div", { class: "sec-label fc-gap" }, "Allowed assets"),
    filter,
    list,
    summary,
    role,
    submit,
    out,
  );
  p.body.append(form);

  const parseRules = (): RulesArg => {
    const pct = (el: HTMLInputElement, name: string, max: bigint) => {
      const v = parseDecimalExact(el.value, 2);
      if (v > max) throw new Error(`${name} is too large.`);
      return Number(v);
    };
    const int = (el: HTMLInputElement, name: string, max: bigint) => {
      const v = parseDecimalExact(el.value, 0);
      if (v > max) throw new Error(`${name} is too large.`);
      return Number(v);
    };
    try {
      const maxLeverageX100 = parseDecimalExact(leverage.value, 2);
      if (maxLeverageX100 === 0n || maxLeverageX100 > 0xffffffffn) throw new Error("Max leverage must be above 0.");
      const maxOrderNotional = parseDecimalExact(maxOrder.value, 6);
      if (maxOrderNotional > 0xffffffffffffffffn) throw new Error("Max order is too large.");
      return {
        maxLeverageX100: Number(maxLeverageX100),
        maxDrawdownBps: pct(drawdown, "Max drawdown", 10_000n),
        dailyLossBps: pct(daily, "Daily loss", 10_000n),
        profitTargetBps: pct(target, "Profit target", 65_535n),
        profitShareBps: pct(share, "Profit share", 10_000n),
        maxOrderNotional,
        maxCoreAgeMs: int(coreAge, "Max EL1Read age", 0xffffffffn),
        maxStateAgeMs: int(stateAge, "Max state age", 0xffffffffn),
      };
    } catch (err) {
      throw err instanceof Error && /Not a number|At most/.test(err.message) ? new Error(`Check the rules: ${err.message}`) : err;
    }
  };

  let roles: FirmRoles | null = null;

  const render = () => {
    const desk = store.desk;
    p.setSub(desk.name);
    setText(
      coreHint,
      desk.venue === "hypercore"
        ? "A real Hyperliquid testnet account the firm funded. The keeper's agent key must be its only approved agent."
        : "Any address not used by another account. The paper venue simulates it with its starting equity.",
    );
    const replay = isReplay();
    submit.disabled = replay;
    role.className = replay ? "note ro-note" : "note";
    if (replay) setText(role, REPLAY_NOTE);
    else if (!roles) setText(role, "");
    else if (!store.conn) setText(role, "Only the firm address can create accounts. Connect the firm's wallet to create one.");
    else if (!isMe(roles.firm)) setText(role, "Only the firm address can create accounts. The connected wallet is not the firm, so the simulation will refuse it.");
    else setText(role, "The connected wallet is the firm.");
  };

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (isReplay()) return;
    let args: readonly [Address, Address, RulesArg, readonly number[]];
    try {
      args = [addr(trader.value, "Trader address"), addr(core.value, "HyperCore account address"), parseRules(), [...chosen].sort((a, b) => a - b)];
      if (args[3].length === 0) throw new Error("Pick at least one asset.");
    } catch (err) {
      message(out, "error", err instanceof Error ? err.message : String(err));
      return;
    }
    const propFirm = store.desk.propFirm;
    submit.disabled = true;
    console.log("createAccount", { propFirm, args });
    void runTx({
      out,
      simulate: async (account) => (await publicClient.simulateContract({ account, address: propFirm, abi: propFirmAbi, functionName: "createAccount", args })).request,
      send: (req, conn) => conn.client.writeContract(req),
    }).finally(() => {
      submit.disabled = isReplay();
    });
  });

  const loadRoles = async () => {
    roles = null;
    render();
    try {
      roles = await firmRoles(store.desk.propFirm);
    } catch {
      roles = null;
    }
    render();
  };

  on("desk", () => {
    chosen.clear();
    touched = false;
    clearMessage(out);
    renderAssets();
    void loadRoles();
  });
  on("meta", renderAssets);
  on(["conn", "mode"], render);
  renderAssets();
  void loadRoles();
}
