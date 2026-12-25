// Public configuration, one entry per network (from the root .env and .env.mainnet, or the host's environment, via
// next.config.ts). One app serves both: the visitor picks the network with the switch in the header, and the choice
// is applied when the page loads, before anything reads the chain (D-056). Testnet is the default; mainnet handles
// real money (D-051).
export type Network = "testnet" | "mainnet";

interface NetworkValues {
  rpcUrl: string;
  passphrase: string;
  usdcSac: string;
  factory: string;
  lockbox: string;
  deployLedger: number;
  indexerUrl: string;
  /** A standby indexer for the same network, used while the first doesn't answer (D-080). Empty when there is none. */
  indexerStandbyUrl?: string;
  /** Demo accounts, shown as hints only; any wallet can connect. */
  demo: { business: string; financier: string; client: string };
}

const VALUES = JSON.parse(process.env.NEXT_PUBLIC_NETWORKS || "{}") as Partial<Record<Network, NetworkValues>>;

/** The networks this build can serve, testnet first. */
export const NETWORKS = (["testnet", "mainnet"] as const).filter((n) => VALUES[n]);
export const isNetwork = (n: unknown): n is Network => (n === "testnet" || n === "mainnet") && !!VALUES[n];
/** The network a visitor gets without choosing one. */
export const DEFAULT_NETWORK: Network = process.env.NEXT_PUBLIC_DEFAULT_NETWORK === "mainnet" && VALUES.mainnet ? "mainnet" : "testnet";

function build(n: Network) {
  const mainnet = n === "mainnet";
  return {
    network: n,
    mainnet,
    /** "Stellar testnet" / "Stellar mainnet" */
    networkLabel: mainnet ? "Stellar mainnet" : "Stellar testnet",
    /** "testnet USDC" / "USDC" */
    usdcLabel: mainnet ? "USDC" : "testnet USDC",
    ...(VALUES[n] ?? { rpcUrl: "", passphrase: "", usdcSac: "", factory: "", lockbox: "", deployLedger: 0, indexerUrl: "", indexerStandbyUrl: "", demo: { business: "", financier: "", client: "" } }),
  };
}

/** Another network's values (for one check against it, such as "is this lockbox from the other network?"). */
export const networkValues = (n: Network) => (isNetwork(n) ? build(n) : null);

/** The active network's values. Read it at the time of use: switching networks replaces its fields. */
export const CONFIG: ReturnType<typeof build> = build(DEFAULT_NETWORK);

const listeners: Array<() => void> = [];
/** Runs `fn` whenever the active network changes (to rebuild clients and drop caches). */
export function onNetworkChange(fn: () => void) {
  listeners.push(fn);
}
/** Makes `n` the active network. Returns false if it already is, or this build doesn't serve it. */
export function applyNetwork(n: Network): boolean {
  if (n === CONFIG.network || !isNetwork(n)) return false;
  Object.assign(CONFIG, build(n));
  for (const fn of listeners) fn();
  return true;
}

/** Where the visitor's choice is kept between visits (set only by the header switch). */
export const NETWORK_KEY = "lockbox-network";
/** Where a network named in a link is kept for the rest of this tab's visit, without changing the saved choice. */
export const SESSION_NETWORK_KEY = "lockbox-network-session";

/**
 * The network this page load should use: the network whose lockbox a pay link names (a pay link's lockbox exists
 * on one network only, so a stray `?network=` can't put it on the wrong one: audit B5), else a `?network=` in the
 * address, else one a link named earlier in this tab (session storage), else the visitor's saved choice, else the
 * default. A link's network applies to that visit only; only the header switch saves a choice (audit). BOOT_NETWORK
 * (below) runs the same steps before React hydrates, so the page can stay hidden until the switch is made.
 */
export function wantedNetwork(): Network {
  if (typeof window === "undefined") return DEFAULT_NETWORK;
  const pay = /^\/pay\/(C[A-Z2-7]{55})\//.exec(window.location.pathname)?.[1];
  const owner = NETWORKS.find((n) => VALUES[n]?.lockbox === pay);
  if (owner) return owner;
  const param = new URLSearchParams(window.location.search).get("network");
  if (isNetwork(param)) return param;
  try {
    const visit = window.sessionStorage.getItem(SESSION_NETWORK_KEY);
    if (isNetwork(visit)) return visit;
    const kept = window.localStorage.getItem(NETWORK_KEY);
    if (isNetwork(kept)) return kept;
  } catch { /* storage blocked: use the default */ }
  return DEFAULT_NETWORK;
}

/** wantedNetwork as a script for <head>: marks the page while a network other than the rendered one is wanted. */
export const BOOT_NETWORK = `(() => {
  const nets = ${JSON.stringify(Object.fromEntries(NETWORKS.map((n) => [n, VALUES[n]!.lockbox])))}, def = ${JSON.stringify(DEFAULT_NETWORK)};
  let want = Object.keys(nets).find((n) => (/^\\/pay\\/(C[A-Z2-7]{55})\\//.exec(location.pathname) || [])[1] === nets[n]);
  if (!want) want = new URLSearchParams(location.search).get("network");
  if (!(want in nets)) want = null;
  if (!want) { try { want = sessionStorage.getItem(${JSON.stringify(SESSION_NETWORK_KEY)}); if (!(want in nets)) want = localStorage.getItem(${JSON.stringify(NETWORK_KEY)}); } catch {} }
  if (want in nets && want !== def) document.documentElement.setAttribute("data-net-pending", "");
})();`;

/** A link to `path` on the active network, so whoever opens it lands on the same network. */
export const withNetwork = (path: string) => `${path}${path.includes("?") ? "&" : "?"}network=${CONFIG.network}`;

const explorer = () => `https://stellar.expert/explorer/${CONFIG.mainnet ? "public" : "testnet"}`;
export const explorerTx = (hash: string) => `${explorer()}/tx/${hash}`;
export const explorerContract = (id: string) => `${explorer()}/contract/${id}`;
