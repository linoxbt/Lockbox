"use client";
// Is everything this app relies on working? Stellar RPC, the indexer, the
// sweep keeper and the contracts, each checked live.
import { Icon } from "@/components/icons.tsx";
import { Pill, TxLink } from "@/components/ui.tsx";
import { read, sc, server, usdc } from "@/lib/chain.ts";
import { CONFIG, explorerContract } from "@/lib/config.ts";
import { ago, when } from "@/lib/describe.ts";
import { usePoll } from "@/lib/hooks.ts";
import { indexer } from "@/lib/indexer.ts";
import proof from "@/lib/proof-data.json";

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
    const h = await indexer.health();
    return { ...h, ms: Math.round(performance.now() - t) };
  }, 5000);
  const ev = usePoll(() => indexer.events(), 15000);
  const contracts = usePoll(async () => {
    const [genuine, hash, token, business] = await Promise.all([
      read<boolean>(CONFIG.factory, "is_lockbox", [sc.addr(CONFIG.lockbox)]),
      read<unknown>(CONFIG.factory, "lockbox_wasm_hash"),
      read<string>(CONFIG.lockbox, "usdc"),
      read<string>(CONFIG.lockbox, "business"),
    ]);
    return { genuine, hash: toHex(hash), token, business };
  }, 30000);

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
          <h1 data-lines>Status</h1>
          <p>Live health of every service this app depends on. Checked every five seconds from your browser.</p>
        </div>
      </header>

      <section className={`card overall ${loading ? "" : overall}`} data-testid="overall" data-state={overall}>
        <span className="overall-mark">{overall === "good" ? <Icon.Check size={22} /> : <Icon.X size={22} />}</span>
        <div>
          <h2>{loading ? "Checking…" : overall === "good" ? "All systems operational" : overall === "warn" ? "Partly degraded" : "Something is down"}</h2>
          <p className="small muted">{CONFIG.networkLabel}, ledger {latest?.toLocaleString("en-US") ?? "…"}</p>
        </div>
      </section>

      <div className="grid-2">
        <Service title="Stellar RPC" tone={rpcTone} detail={rpc.error ?? undefined}>
          <dt>Endpoint</dt><dd className="mono small">{CONFIG.rpcUrl}</dd>
          <dt>Latest ledger</dt><dd>{latest?.toLocaleString("en-US") ?? "…"}</dd>
          <dt>Protocol</dt><dd>{rpc.data ? `version ${rpc.data.protocol}` : "…"}</dd>
          <dt>Event retention</dt><dd>{rpc.data ? `${rpc.data.ledgerRetentionWindow.toLocaleString("en-US")} ledgers, from ${rpc.data.oldestLedger.toLocaleString("en-US")}` : "…"}</dd>
          <dt>Response</dt><dd>{rpc.data ? `${rpc.data.ms} ms` : "…"}</dd>
        </Service>

        <Service title="Indexer" tone={idxTone} detail={idx.error ?? (idx.data && idx.data.lockbox !== CONFIG.lockbox ? "It follows a different lockbox." :
          idx.data?.historyGap ?? (idx.data?.ready === false ? `Not ready: ${idx.data.lastError ?? "catching up"}` : undefined))}>
          <dt>Endpoint</dt><dd className="mono small">{CONFIG.indexerUrl}</dd>
          <dt>Indexed to</dt><dd>{idx.data ? `ledger ${idx.data.cursorLedger.toLocaleString("en-US")}` : "…"}</dd>
          <dt>Behind RPC</dt><dd>{lag !== null ? `${lag} ledger${lag === 1 ? "" : "s"}` : "…"}</dd>
          <dt>Last poll</dt><dd>{idx.data?.lastPoll ? ago(idx.data.lastPoll.at) : "…"}</dd>
          <dt>History</dt><dd>{idx.data ? (idx.data.historyGap ? <Pill tone="warn">gap</Pill> : <Pill tone="good">complete from ledger {idx.data.startLedger?.toLocaleString("en-US") ?? CONFIG.deployLedger.toLocaleString("en-US")}</Pill>) : "…"}</dd>
          <dt>Response</dt><dd>{idx.data ? `${idx.data.ms} ms` : "…"}</dd>
        </Service>

        <Service title="Sweep keeper" tone={keeperTone} detail={!idx.data ? undefined :
          idx.data.keeper !== "on" ? "The keeper is off. Payments still wait safely in the lockbox; anyone can call sweep()." :
          idx.data.keeperLowBalance ? "The keeper account is low on XLM for fees. Top it up, or it will stop sweeping." : undefined}>
          <dt>State</dt><dd>{idx.data ? (idx.data.keeper === "on" ? "running beside the indexer" : idx.data.keeper) : "…"}</dd>
          <dt>Fee balance</dt><dd>{idx.data?.keeperXlm != null ? `${Number(idx.data.keeperXlm).toFixed(2)} XLM` : "…"}</dd>
          <dt>Sweeps</dt><dd>{ev.data ? `${sweeps.length}, ${usdc(swept)} USDC to financiers` : "…"}</dd>
          <dt>Last sweep</dt><dd>{lastSweep ? <>{when(lastSweep.closedAt)} <TxLink hash={lastSweep.txHash} /></> : ev.data ? "none yet" : "…"}</dd>
        </Service>

        <Service title="Contracts" tone={chainTone} detail={contracts.error ?? undefined}>
          <dt>Factory</dt><dd><a className="tx" href={explorerContract(CONFIG.factory)} target="_blank" rel="noreferrer">{CONFIG.factory.slice(0, 10)}… ↗</a></dd>
          <dt>Lockbox</dt><dd><a className="tx" href={explorerContract(CONFIG.lockbox)} target="_blank" rel="noreferrer">{CONFIG.lockbox.slice(0, 10)}… ↗</a> {contracts.data ? (contracts.data.genuine ? <Pill tone="good">from the factory</Pill> : <Pill tone="bad">not from the factory</Pill>) : null}</dd>
          <dt>Token</dt><dd>{contracts.data ? (contracts.data.token === CONFIG.usdcSac ? <Pill tone="good">{CONFIG.usdcLabel}</Pill> : <Pill tone="bad">unexpected token</Pill>) : "…"}</dd>
          <dt>Lockbox code</dt><dd className="mono small" title={contracts.data?.hash}>{contracts.data ? `${contracts.data.hash.slice(0, 16)}…` : "…"}</dd>
          <dt>Deployed at</dt><dd>ledger {CONFIG.deployLedger.toLocaleString("en-US")}</dd>
        </Service>
      </div>
      <p className="muted small" data-testid="builds" style={{ marginTop: 18 }}>
        This app is built from commit <Commit sha={process.env.NEXT_PUBLIC_BUILD_COMMIT} />. The payment history service runs
        commit <Commit sha={idx.data?.build ?? undefined} />.
      </p>
    </>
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
  return <a className="tx" href={`${proof.repo}/commit/${sha}`} target="_blank" rel="noreferrer">{sha.slice(0, 7)} ↗</a>;
}
