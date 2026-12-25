"use client";
// Is everything this app relies on working? Stellar RPC, the indexer, the
// sweep keeper and the contracts, each checked live.
import { Icon } from "@/components/icons.tsx";
import { Addr, Pill, TxLink } from "@/components/ui.tsx";
import { read, sc, server, usdc } from "@/lib/chain.ts";
import { CONFIG, explorerContract } from "@/lib/config.ts";
import { ago, when } from "@/lib/describe.ts";
import { usePoll } from "@/lib/hooks.ts";
import { activeIndexerUrl, indexer, IndexerError } from "@/lib/indexer.ts";
import { useWorkspace } from "@/lib/workspace.tsx";
import { PROOF } from "@/lib/proof-summary.ts";

type Tone = "good" | "warn" | "bad";
const STATE: Record<Tone, string> = { good: "Operational", warn: "Degraded", bad: "Down" };

function toHex(v: unknown): string {
  if (v instanceof Uint8Array) return Array.from(v, (b) => b.toString(16).padStart(2, "0")).join("");
  return String(v);
}

export default function StatusPage() {
  const rpc = usePoll(async () => {
    const t = performance.now();
    const h = await server.getHealth();
    const latest = await server.getLatestLedger();
    return { ...h, protocol: latest.protocolVersion, ms: Math.round(performance.now() - t) };
  }, 5000);
  const idx = usePoll(async () => {
    const t = performance.now();
    const h = await indexer.health(CONFIG.lockbox);
    return { ...h, ms: Math.round(performance.now() - t) };
  }, 5000);
  const ev = usePoll(() => indexer.events(CONFIG.lockbox), 15000);
  const contracts = usePoll(async () => {
    const [genuine, hash, token, business] = await Promise.all([
      read<boolean>(CONFIG.factory, "is_lockbox", [sc.addr(CONFIG.lockbox)]),
      read<unknown>(CONFIG.factory, "lockbox_wasm_hash"),
      read<string>(CONFIG.lockbox, "usdc"),
      read<string>(CONFIG.lockbox, "business"),
    ]);
    return { genuine, hash: toHex(hash), token, business };
  }, 30000);

  // The connected wallet's own lockbox, when it has one other than the demo: the indexer follows it separately (D-074).
  const ws = useWorkspace();
  const own = ws.lockbox && ws.lockbox !== CONFIG.lockbox ? ws.lockbox : null;
  const mine = usePoll(async () => {
    if (!own) return null;
    try {
      return { followed: true as const, ...(await indexer.health(own)) };
    } catch (e) {
      if (e instanceof IndexerError && e.status === 404) return { followed: false as const };
      throw e;
    }
  }, 10000, [own]);

  const latest = rpc.data?.latestLedger ?? null;
  const lag = latest !== null && idx.data ? Math.max(0, latest - idx.data.cursorLedger) : null;
  const pollAge = idx.data?.lastPoll ? (Date.now() - Date.parse(idx.data.lastPoll.at)) / 1000 : null;
  const sweeps = (ev.data ?? []).filter((e) => e.name === "swept");
  const lastSweep = sweeps.at(-1) ?? null;
  const swept = sweeps.reduce((t, e) => t + BigInt(e.data.paid ?? 0), 0n);

  const rpcTone: Tone = rpc.error ? "bad" : rpc.data?.status === "healthy" ? "good" : "warn";
  const idxTone: Tone = idx.error || (idx.data && idx.data.lockbox !== CONFIG.lockbox) ? "bad"
    : idx.data?.ready === false || idx.data?.historyGap || (lag !== null && lag > 60) || (pollAge !== null && pollAge > 120) ? "warn" : "good";
  const keeperTone: Tone = idx.error ? "bad" : idx.data?.keeper === "on" && !idx.data.keeperLowBalance ? "good" : "warn";
  const chainTone: Tone = contracts.error ? "bad" : contracts.data ? (contracts.data.genuine && contracts.data.token === CONFIG.usdcSac ? "good" : "bad") : "warn";
  const tones = [rpcTone, idxTone, keeperTone, chainTone];
  const overall: Tone = tones.includes("bad") ? "bad" : tones.includes("warn") ? "warn" : "good";
  const loading = !rpc.data && !rpc.error;

  return (
    <>
      <header className="ph">
        <div>
          <h1>Status</h1>
        </div>
      </header>

      <section className={`card overall ${loading ? "" : overall}`} data-testid="overall" data-state={overall}>
        <span className="overall-mark">{overall === "good" ? <Icon.Check size={22} /> : <Icon.X size={22} />}</span>
        <div>
          <h2>{loading ? "Checking…" : overall === "good" ? "Operational" : overall === "warn" ? "Degraded" : "Down"}</h2>
          <p className="small muted">{CONFIG.networkLabel}, ledger {latest?.toLocaleString("en-US") ?? "…"}</p>
        </div>
      </section>

      <div className="grid-2">
        <Service title="Stellar RPC" tone={rpcTone} detail={rpc.error ?? undefined}>
          <dt>Endpoint</dt><dd className="mono small">{CONFIG.rpcUrl}</dd>
          <dt>Latest ledger</dt><dd>{latest?.toLocaleString("en-US") ?? "…"}</dd>
          <dt>Protocol</dt><dd>{rpc.data ? `version ${rpc.data.protocol}` : "…"}</dd>
          <dt>Retention</dt><dd>{rpc.data ? `${rpc.data.ledgerRetentionWindow.toLocaleString("en-US")} ledgers, from ${rpc.data.oldestLedger.toLocaleString("en-US")}` : "…"}</dd>
          <dt>Response</dt><dd>{rpc.data ? `${rpc.data.ms} ms` : "…"}</dd>
        </Service>

        <Service title="Indexer" tone={idxTone} detail={idx.error ?? (idx.data && idx.data.lockbox !== CONFIG.lockbox ? "Other lockbox" :
          idx.data?.historyGap ?? (idx.data?.ready === false ? `Not ready: ${idx.data.lastError ?? "syncing"}` : undefined))}>
          <dt>Endpoint</dt><dd className="mono small">{activeIndexerUrl()}</dd>
          {CONFIG.indexerStandbyUrl ? <><dt>Standby</dt><dd>{activeIndexerUrl() === CONFIG.indexerUrl ? <Pill tone="good">Ready</Pill> : <Pill tone="warn">In use</Pill>}</dd></> : null}
          <dt>Indexed to</dt><dd>{idx.data ? `ledger ${idx.data.cursorLedger.toLocaleString("en-US")}` : "…"}</dd>
          <dt>Behind RPC</dt><dd>{lag !== null ? `${lag} ledger${lag === 1 ? "" : "s"}` : "…"}</dd>
          <dt>Last poll</dt><dd>{idx.data?.lastPoll ? ago(idx.data.lastPoll.at) : "…"}</dd>
          <dt>History</dt><dd>{idx.data ? (idx.data.historyGap ? <Pill tone="warn">gap</Pill> : <Pill tone="good">Complete</Pill>) : "…"}</dd>
          <dt>Response</dt><dd>{idx.data ? `${idx.data.ms} ms` : "…"}</dd>
        </Service>

        <Service title="Keeper" tone={keeperTone} detail={!idx.data ? undefined :
          idx.data.keeper === "standby" ? "Standby" : idx.data.keeper !== "on" ? "Off" :
          idx.data.keeperLowBalance ? "Low XLM" : undefined}>
          <dt>State</dt><dd>{idx.data ? (idx.data.keeper === "on" ? "On" : idx.data.keeper === "standby" ? "Standby" : idx.data.keeper) : "…"}</dd>
          <dt>Fee balance</dt><dd>{idx.data?.keeperXlm != null ? `${Number(idx.data.keeperXlm).toFixed(2)} XLM` : "…"}</dd>
          <dt>Sweeps</dt><dd>{ev.data ? `${sweeps.length}, ${usdc(swept)} USDC` : "…"}</dd>
          <dt>Last sweep</dt><dd>{lastSweep ? <>{when(lastSweep.closedAt)} <TxLink hash={lastSweep.txHash} /></> : ev.data ? "None" : "…"}</dd>
        </Service>

        {own ? <OwnLockbox lockbox={own} latest={latest} h={mine.data} error={mine.error} /> : null}

        <Service title="Contracts" tone={chainTone} detail={contracts.error ?? undefined}>
          <dt>Factory</dt><dd><a className="tx" href={explorerContract(CONFIG.factory)} target="_blank" rel="noreferrer">{CONFIG.factory.slice(0, 10)}… ↗</a></dd>
          <dt>Lockbox</dt><dd><a className="tx" href={explorerContract(CONFIG.lockbox)} target="_blank" rel="noreferrer">{CONFIG.lockbox.slice(0, 10)}… ↗</a> {contracts.data ? (contracts.data.genuine ? <Pill tone="good">Genuine</Pill> : <Pill tone="bad">Not genuine</Pill>) : null}</dd>
          <dt>Token</dt><dd>{contracts.data ? (contracts.data.token === CONFIG.usdcSac ? <Pill tone="good">{CONFIG.usdcLabel}</Pill> : <Pill tone="bad">Wrong token</Pill>) : "…"}</dd>
          <dt>Lockbox code</dt><dd className="mono small" title={contracts.data?.hash}>{contracts.data ? `${contracts.data.hash.slice(0, 16)}…` : "…"}</dd>
          <dt>Deployed</dt><dd>ledger {CONFIG.deployLedger.toLocaleString("en-US")}</dd>
        </Service>
      </div>
      <p className="muted small" data-testid="builds" style={{ marginTop: 18 }}>
        App <Commit sha={process.env.NEXT_PUBLIC_BUILD_COMMIT} />, indexer <Commit sha={idx.data?.build ?? undefined} />
      </p>
    </>
  );
}

type OwnHealth = ({ followed: true } & Awaited<ReturnType<typeof indexer.health>>) | { followed: false } | null;

/** The indexer's view of the connected wallet's lockbox. */
function OwnLockbox({ lockbox, latest, h, error }: { lockbox: string; latest: number | null; h: OwnHealth; error: string | null }) {
  const lag = latest !== null && h?.followed ? Math.max(0, latest - h.cursorLedger) : null;
  const tone: Tone = error ? "bad" : !h ? "warn" : !h.followed || h.ready === false || h.historyGap || (lag !== null && lag > 60) ? "warn" : "good";
  return (
    <Service title="Your lockbox" tone={tone} detail={error ?? (h && !h.followed ? "Not followed yet" : h?.followed ? h.historyGap ?? (h.ready === false ? "Syncing" : undefined) : undefined)}>
      <dt>Lockbox</dt><dd><Addr value={lockbox} /></dd>
      <dt>Indexed to</dt><dd>{h?.followed ? `ledger ${h.cursorLedger.toLocaleString("en-US")}` : "…"}</dd>
      <dt>Behind RPC</dt><dd>{lag !== null ? `${lag} ledger${lag === 1 ? "" : "s"}` : "…"}</dd>
      <dt>History</dt><dd>{h?.followed ? (h.historyGap ? <Pill tone="warn">gap</Pill> : <Pill tone="good">Complete</Pill>) : "…"}</dd>
      <dt>Keeper</dt><dd>{h?.followed ? (h.keeper === "on" ? "On" : <Pill tone="warn">{h.keeper === "standby" ? "Standby" : "Off"}</Pill>) : "…"}</dd>
    </Service>
  );
}

function Service({ title, tone, detail, children }: { title: string; tone: Tone; detail?: string; children: React.ReactNode }) {
  return (
    <section className="card service" data-testid={`svc-${title.toLowerCase().replace(/\s+/g, "-")}`} data-state={tone}>
      <div className="card-h">
        <h2>{title}</h2>
        <Pill tone={tone}>{tone === "good" ? <Icon.Check size={12} /> : <Icon.X size={12} />} {STATE[tone]}</Pill>
      </div>
      {detail ? <p className="small svc-detail">{detail}</p> : null}
      <dl className="kv">{children}</dl>
    </section>
  );
}

/** A commit, linked to its source on GitHub (the repository named in the proof data), or "unknown". */
function Commit({ sha }: { sha: string | undefined }) {
  if (!sha || !/^[0-9a-f]{7,40}$/.test(sha)) return <>unknown</>;
  return <a className="tx" href={`${PROOF.repo}/commit/${sha}`} target="_blank" rel="noreferrer">{sha.slice(0, 7)} ↗</a>;
}
