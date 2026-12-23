// Wallets: injected EIP-1193 wallets found with EIP-6963, or a burner key in localStorage.

import {
  createWalletClient,
  custom,
  http,
  numberToHex,
  type Account,
  type Address,
  type Chain,
  type EIP1193Provider,
  type Hex,
  type Transport,
  type WalletClient,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { elysiumTestnet } from "./chain";

export type ProviderInfo = { uuid: string; name: string; icon: string; rdns: string };
export type ProviderDetail = { info: ProviderInfo; provider: EIP1193Provider };

type AnnounceEvent = CustomEvent<ProviderDetail>;

export type Connection = {
  kind: "injected" | "burner";
  label: string;
  address: Address;
  client: WalletClient<Transport, Chain, Account>;
  provider?: EIP1193Provider;
};

const BURNER_KEY = "prop-accounts.burnerKey";
const LAST_KEY = "prop-accounts.lastWallet";

const providers = new Map<string, ProviderDetail>();
const providerListeners = new Set<() => void>();

export function discoverWallets(onChange: () => void): void {
  providerListeners.add(onChange);
  if (providerListeners.size > 1) return;
  window.addEventListener("eip6963:announceProvider", (event) => {
    const detail = (event as AnnounceEvent).detail;
    if (!detail?.info?.uuid || !detail.provider) return;
    providers.set(detail.info.uuid, detail);
    providerListeners.forEach((f) => f());
  });
  window.dispatchEvent(new Event("eip6963:requestProvider"));
}

export function listWallets(): ProviderDetail[] {
  return [...providers.values()];
}

// --- burner

export function burnerKey(): Hex | null {
  const k = localStorage.getItem(BURNER_KEY);
  return k && /^0x[0-9a-fA-F]{64}$/.test(k) ? (k as Hex) : null;
}

export function connectBurner(): Connection {
  let key = burnerKey();
  if (!key) {
    key = generatePrivateKey();
    localStorage.setItem(BURNER_KEY, key);
  }
  const account = privateKeyToAccount(key);
  const client = createWalletClient({ account, chain: elysiumTestnet, transport: http() });
  localStorage.setItem(LAST_KEY, "burner");
  return { kind: "burner", label: "Burner key", address: account.address, client };
}

export function forgetBurner(): void {
  localStorage.removeItem(BURNER_KEY);
}

// --- injected

export async function connectInjected(detail: ProviderDetail, silent = false): Promise<Connection | null> {
  const method = silent ? "eth_accounts" : "eth_requestAccounts";
  const accounts = (await detail.provider.request({ method } as never)) as Address[];
  const address = accounts[0];
  if (!address) return null;
  const client = createWalletClient({
    account: address,
    chain: elysiumTestnet,
    transport: custom(detail.provider),
  });
  localStorage.setItem(LAST_KEY, `injected:${detail.info.rdns}`);
  return { kind: "injected", label: detail.info.name, address, client, provider: detail.provider };
}

/** Switches an injected wallet to Elysium testnet, adding the chain if the wallet lacks it. */
export async function ensureChain(conn: Connection): Promise<void> {
  if (conn.kind === "burner" || !conn.provider) return;
  const current = (await conn.provider.request({ method: "eth_chainId" })) as string;
  if (Number(current) === elysiumTestnet.id) return;
  try {
    await conn.client.switchChain({ id: elysiumTestnet.id });
  } catch (e) {
    if (errorCode(e) === 4902 || /unrecognized|not added|unknown chain/i.test(String(e))) {
      await conn.client.addChain({ chain: elysiumTestnet });
      await conn.client.switchChain({ id: elysiumTestnet.id });
    } else {
      throw e;
    }
  }
  const after = (await conn.provider.request({ method: "eth_chainId" })) as string;
  if (after !== numberToHex(elysiumTestnet.id) && Number(after) !== elysiumTestnet.id) {
    throw new Error("Wallet is not on Elysium testnet");
  }
}

function errorCode(e: unknown): number | undefined {
  let cur: unknown = e;
  for (let i = 0; i < 5 && cur && typeof cur === "object"; i++) {
    const c = (cur as { code?: unknown }).code;
    if (typeof c === "number") return c;
    cur = (cur as { cause?: unknown }).cause;
  }
  return undefined;
}

export function lastWallet(): string | null {
  return localStorage.getItem(LAST_KEY);
}

export function clearLastWallet(): void {
  localStorage.removeItem(LAST_KEY);
}
