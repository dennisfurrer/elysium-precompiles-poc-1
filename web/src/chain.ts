import { createPublicClient, defineChain, http, zeroAddress, type Address } from "viem";
import deployments from "./deployments.json";

export const elysiumTestnet = defineChain({
  id: 99801,
  name: "Elysium testnet",
  nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
  rpcUrls: { default: { http: ["https://testnet-rpc.elysium.kinetiq.xyz"] } },
  blockExplorers: { default: { name: "Elysium explorer", url: "https://testnet.elysium.kinetiq.xyz" } },
  contracts: { multicall3: { address: "0xcA11bde05977b3631167028862bE2a173976CA11" } },
  testnet: true,
});

export const publicClient = createPublicClient({
  chain: elysiumTestnet,
  transport: http(undefined, { batch: false }),
  batch: { multicall: true },
});

/** EL1Read status precompile (undocumented, read from the chain). */
export const EL1_STATUS: Address = "0x0000000000000000000000000000000000000e15";

export type HlNetwork = "mainnet" | "testnet";

/** A PropFirm and where its keeper executes: a real HyperCore account or the paper venue. */
export type Desk = {
  id: string;
  name: string;
  propFirm: Address;
  venue: "hypercore" | "paper";
  /** Hyperliquid network whose prices and asset ids the desk uses. */
  hl: HlNetwork;
  block: number;
};

export type Deployments = {
  chainId: number;
  propFirm: Address;
  reportedState: Address;
  payoutToken: Address;
  block: number;
  desks: Desk[];
};

export const deployed: Deployments = deployments as Deployments;

export const isDeployed: boolean =
  deployed.chainId === elysiumTestnet.id &&
  deployed.propFirm !== zeroAddress &&
  deployed.reportedState !== zeroAddress &&
  deployed.payoutToken !== zeroAddress;

const explorer = elysiumTestnet.blockExplorers.default.url;
export const txUrl = (hash: string): string => `${explorer}/tx/${hash}`;
export const addressUrl = (a: string): string => `${explorer}/address/${a}`;
export const blockUrl = (n: bigint | number): string => `${explorer}/block/${n.toString()}`;
