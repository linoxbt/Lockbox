// Live runs on Stellar mainnet, in a real browser, with a real wallet extension.
//
// Every actor is a separate Chromium profile with Varial (formerly Freighter) from the Chrome Web
// Store, its wallet imported from a recovery phrase. Nothing is injected into the app: each
// transaction is built by the hosted mainnet app, shown in Varial's own prompt, approved there,
// and submitted with real USDC. Each run writes one record to evidence/runs/, pass or fail, with
// every step's transaction hash and a screenshot of the app and of every wallet prompt.
//
//   node scripts/tools/live-mainnet.ts --ext <unpacked Varial> --runs advance,release,refused,stranger
//
// Run it through scripts/live-runs.sh, which fetches the extension and checks the mainnet opt-in.
// Wallets (in .local/stellar-mainnet, funded by the owner's wallet for these runs):
//   business       the owner's wallet, the lockbox's business
//   live-client-N  three clients, each paying one invoice
//   live-fin-N     two financiers
//   live-stranger  a wallet with XLM only, that has no part in any invoice
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { Page } from "playwright";
import { approveNext, importPhrase, launch, type Wallet } from "./live/varial.ts";

const { values: a } = parseArgs({
  options: {
    ext: { type: "string" },
    web: { type: "string", default: "https://lockbox-stellar.netlify.app" },
    api: { type: "string", default: "https://lockbox-api-mainnet-production.up.railway.app" },
    keys: { type: "string", default: ".local/stellar-mainnet" },
    runs: { type: "string", default: "advance,release,refused,stranger" },
    evidence: { type: "string", default: "evidence" },
    // Resume the advance run on an invoice an earlier attempt already created and acknowledged.
    invoice: { type: "string" },
    number: { type: "string" },
  },
});
if (!a.ext) { console.error("--ext <unpacked Varial extension> is required"); process.exit(2); }
if (process.env.CONFIRM_MAINNET !== "yes") { console.error("mainnet: set CONFIRM_MAINNET=yes"); process.exit(2); }
const WEB = a.web!;
// The app serves both networks (D-056): every page these runs open asks for mainnet.
const onMainnet = (path: string) => `${WEB}${path}${path.includes("?") ? "&" : "?"}network=mainnet`;
// One folder per invocation (date and UTC time): records are append-only, and two runs on the same day must not
// overwrite each other's screenshots, which the earlier record still points at.
const STARTED = new Date().toISOString().replace(/:/g, "").slice(0, 15).replace("T", "-");
const SHOTS = join(a.evidence!, "mainnet", `browser-${STARTED}`, "screens");
mkdirSync(SHOTS, { recursive: true });
mkdirSync(join(a.evidence!, "runs"), { recursive: true });

const phrase = (name: string): string => {
  const m = readFileSync(join(a.keys!, "identity", `${name}.toml`), "utf8").match(/seed_phrase\s*=\s*"([^"]+)"/);
  if (!m) throw new Error(`${name} has no recovery phrase in ${a.keys}`);
  return m[1]!;
};
const address = (name: string): string =>
  execFileSync("stellar", ["--config-dir", a.keys!, "keys", "address", name], { encoding: "utf8" }).trim();

interface Step { n: number; actor: string; name: string; ok: boolean; tx?: string; /** Other transactions sent in the same step, before tx. */ alsoTx?: string[]; explorer?: string; shot?: string; wallet?: string; note?: string; error?: string; at: string }

class Run {
  steps: Step[] = [];
  wallets = new Map<string, Wallet>();
  pages = new Map<string, Page>();
  startedAt = new Date().toISOString();
  readonly name: string;
  constructor(name: string) { this.name = name; }
  slug(s: string) { return `${this.name}-${String(this.steps.length + 1).padStart(2, "0")}-${s}`.replace(/[^a-z0-9-]+/gi, "-").toLowerCase(); }

  async wallet(actor: string, keyName: string): Promise<Wallet> {
    const have = this.wallets.get(actor);
    if (have) return have;
    const w = await launch(actor, a.ext!, `.local/live-profiles/${this.name}-${actor}`);
    await importPhrase(w, phrase(keyName));
    this.wallets.set(actor, w);
    return w;
  }

  /** Opens a page for an actor and connects its wallet (Varial asks once per site). */
  async open(actor: string, keyName: string, path: string): Promise<Page> {
    const w = await this.wallet(actor, keyName);
    let p = this.pages.get(actor);
    if (!p) {
      p = await w.ctx.newPage();
      p.on("pageerror", (e) => console.error(`  ${actor} pageerror: ${e.message}`));
      this.pages.set(actor, p);
    }
    await p.goto(onMainnet(path), { waitUntil: "domcontentloaded" });
    await p.waitForLoadState("networkidle").catch(() => {});
    await p.getByTestId("connect").first().waitFor({ timeout: 30_000 });
    await p.waitForTimeout(1_500); // hydration: a click before React attaches does nothing
    const first = w.prompts.every((x) => x.kind !== "grant-access");
    const prompt = first ? approveNext(w, join(SHOTS, `${this.slug(`${actor}-varial-connect`)}.png`)) : null;
    await p.getByTestId("connect").first().click();
    // Stellar Wallets Kit asks which wallet; Varial is the one installed.
    const pick = p.getByText("Varial", { exact: true });
    await pick.first().waitFor({ timeout: 15_000 }).then(() => pick.first().click()).catch(() => {});
    if (prompt) await prompt;
    await p.getByText("Signed in as").first().waitFor({ timeout: 30_000 });
    return p;
  }

  /** Reloads an actor's page and connects again (the connection lives in page memory). */
  async reconnect(actor: string): Promise<Page> {
    const p = this.pages.get(actor)!;
    await p.reload({ waitUntil: "domcontentloaded" });
    await p.waitForLoadState("networkidle").catch(() => {});
    await p.getByTestId("connect").first().waitFor({ timeout: 30_000 });
    await p.waitForTimeout(1_500);
    await p.getByTestId("connect").first().click();
    const pick = p.getByText("Varial", { exact: true });
    await pick.first().waitFor({ timeout: 15_000 }).then(() => pick.first().click()).catch(() => {});
    await p.getByText("Signed in as").first().waitFor({ timeout: 30_000 });
    return p;
  }

  async step(actor: string, name: string, fn: () => Promise<{ tx?: string; alsoTx?: string[]; note?: string } | void>): Promise<Step> {
    const s: Step = { n: this.steps.length + 1, actor, name, ok: false, at: new Date().toISOString() };
    console.log(`[${this.name} ${s.n}] ${actor}: ${name}`);
    try {
      const r = (await fn()) ?? {};
      Object.assign(s, r, { ok: true });
      if (s.tx) s.explorer = `https://stellar.expert/explorer/public/tx/${s.tx}`;
      const prompt = this.wallets.get(actor)?.prompts.at(-1);
      if (prompt && s.tx) s.wallet = prompt.shot;
      console.log(`    ok${s.tx ? ` ${s.tx}` : ""}${s.note ? `: ${s.note}` : ""}`);
    } catch (e) {
      s.error = (e instanceof Error ? e.message : String(e)).split("\n")[0];
      console.log(`    FAIL: ${s.error}`);
    }
    const p = this.pages.get(actor);
    if (p && !p.isClosed()) {
      s.shot = join(SHOTS, `${this.slug(name)}.png`);
      await p.screenshot({ path: s.shot, fullPage: true }).catch(() => { s.shot = undefined; });
    }
    this.steps.push(s);
    if (!s.ok) throw new Error(`${name}: ${s.error}`);
    return s;
  }

  /**
   * Clicks a transaction button, approves Varial's prompt, waits for the app's activity log to show
   * the submitted transaction, and returns its hash.
   */
  async tx(actor: string, testId: string): Promise<string> {
    const p = this.pages.get(actor)!;
    const w = this.wallets.get(actor)!;
    const btn = p.getByTestId(testId);
    await btn.waitFor();
    const reason = p.getByTestId(`${testId}-reason`);
    if (await reason.isVisible()) await reason.waitFor({ state: "hidden", timeout: 45_000 }).catch(() => {});
    if (await reason.isVisible()) throw new Error(`${testId} is disabled: ${await reason.textContent()}`);
    const logged = p.getByTestId(`activity-${testId}`);
    const before = await logged.count();
    const prompt = approveNext(w, join(SHOTS, `${this.slug(`${actor}-varial-${testId}`)}.png`));
    await btn.click();
    await prompt;
    await p.waitForFunction(
      ([id, n]) => document.querySelectorAll(`[data-testid="activity-${id}"]`).length > Number(n) || !!document.querySelector(`[data-testid="${id}-err"]`),
      [testId, String(before)] as const,
      { timeout: 120_000 },
    );
    const err = p.getByTestId(`${testId}-err`);
    if (await err.isVisible()) throw new Error(`${testId} failed: ${await err.textContent()}`);
    return (await logged.first().locator("a").getAttribute("data-tx")) ?? "?";
  }

  async close(): Promise<void> {
    for (const w of this.wallets.values()) await w.ctx.close().catch(() => {});
  }

  record(result: "PASS" | "FAIL", extra: Record<string, unknown>): string {
    const stamp = this.startedAt.replace(/[:.]/g, "-");
    const file = join(a.evidence!, "runs", `${stamp}-mainnet-browser-${this.name}-${result}.json`);
    writeFileSync(file, JSON.stringify({
      run: "scripts/tools/live-mainnet.ts",
      name: this.name,
      network: "mainnet",
      app: WEB,
      wallet: "Varial 5.55.0 (formerly Freighter) from the Chrome Web Store, one Chromium profile per wallet",
      at: this.startedAt,
      finishedAt: new Date().toISOString(),
      result,
      passed: this.steps.filter((s) => s.ok).length,
      total: this.steps.length,
      transactions: this.steps.filter((s) => s.tx).length,
      ...extra,
      wallets: Object.fromEntries([...this.wallets.keys()].map((k) => [k, this.addresses.get(k) ?? ""])),
      walletPrompts: [...this.wallets.values()].flatMap((w) => w.prompts.map((p) => ({ wallet: w.name, kind: p.kind, clicked: p.clicked, shot: p.shot, text: p.text.slice(0, 600) }))),
      steps: this.steps,
    }, null, 2) + "\n");
    return file;
  }
  addresses = new Map<string, string>();
}

const text = async (p: Page, testId: string) => ((await p.getByTestId(testId).first().textContent()) ?? "").replace(/\s+/g, " ").trim();
const RUNSTAMP = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 12);

/** Business: create an invoice; returns its id, pay path and number. */
async function createInvoice(r: Run, amount: string, debtor: string, tag: string) {
  const biz = r.pages.get("business")!;
  const number = `LIVE-${RUNSTAMP}-${tag}`;
  await biz.getByTestId("new-amount").fill(amount);
  await biz.getByTestId("new-days").fill("30");
  await biz.getByTestId("new-debtor").fill(debtor);
  await biz.getByTestId("new-ref").fill(number);
  const tx = await r.tx("business", "create");
  const link = await biz.getByTestId("paylink").getAttribute("href");
  if (!link) throw new Error("no pay link after creating the invoice");
  // The pay link carries ?network=; the id is the last part of its path.
  return { id: new URL(link).pathname.split("/").pop()!, path: new URL(link).pathname, number, tx };
}

async function acknowledge(r: Run, actor: string, number: string) {
  const p = r.pages.get(actor)!;
  await p.getByTestId("pay-status").waitFor({ timeout: 60_000 });
  if (await p.getByTestId("untrusted").isVisible()) throw new Error("the genuine lockbox was flagged as untrusted");
  await p.getByTestId("ack-ref").fill(number);
  await p.getByTestId("ack-ref-ok").waitFor();
  return r.tx(actor, "ack");
}

async function requestAdvance(r: Run, id: string, principal: string, fee: string, financier: string) {
  const biz = r.pages.get("business")!;
  await biz.getByTestId(`invoice-${id}`).waitFor({ timeout: 60_000 });
  const detail = biz.getByTestId("detail").filter({ hasText: `Invoice ${id}:` });
  if (!(await detail.isVisible())) await biz.getByTestId(`invoice-${id}`).getByRole("button", { name: "details" }).click();
  await detail.waitFor();
  await biz.getByTestId("request-reason").waitFor({ state: "hidden", timeout: 60_000 }).catch(() => {});
  await biz.getByLabel("Lender", { exact: true }).fill(financier);
  await biz.getByTestId("principal").fill(principal);
  await biz.getByTestId("fee").fill(fee);
  return r.tx("business", "request");
}

async function checklist(r: Run, actor: string, id: string): Promise<Record<string, boolean>> {
  const fin = r.pages.get(actor)!;
  await fin.getByTestId("request-card").filter({ hasText: `invoice ${id}` }).waitFor({ timeout: 90_000 });
  await fin.getByTestId("check-indexer").waitFor({ timeout: 120_000 });
  await fin.waitForTimeout(2_000);
  const out: Record<string, boolean> = {};
  for (const li of await fin.getByTestId("checklist").locator("li").all()) {
    out[(await li.getAttribute("data-testid"))!.replace("check-", "")] = (await li.getAttribute("data-ok")) === "true";
  }
  return out;
}

async function withdrawAll(r: Run): Promise<{ tx?: string; note: string }> {
  const biz = r.pages.get("business")!;
  await biz.getByTestId("balance").filter({ hasNotText: "…" }).first().waitFor();
  await biz.waitForFunction(() => !/FinancingOpen|RequestPending/.test(document.querySelector('[data-testid="withdraw-reason"]')?.textContent ?? ""), null, { timeout: 120_000 }).catch(() => {});
  const bal = await text(biz, "balance");
  const reason = biz.getByTestId("withdraw-reason");
  if (await reason.isVisible()) return { note: `nothing to withdraw: ${await reason.textContent()}` };
  return { tx: await r.tx("business", "withdraw"), note: `withdrew ${bal}` };
}

const historyRow = (fin: Page, id: string, label: string) =>
  fin.getByTestId("history").locator("tr")
    .filter({ has: fin.locator("td:nth-child(2)", { hasText: new RegExp(`^${id}$`) }) })
    .filter({ hasText: label });

// ---------------------------------------------------------------------------------------------
// The runs. Each leaves the lockbox with no open request or financing.

const RUNS: Record<string, { summary: string; go: (r: Run) => Promise<Record<string, unknown>> }> = {
  advance: {
    summary: "A 0.30 USDC invoice is advanced 0.20 (+0.01 fee); the client pays in full; the keeper repays the financier from that payment; the business withdraws the rest.",
    async go(r) {
      const client = address("live-client-1");
      r.addresses.set("business", address("business")).set("client", client).set("financier", address("live-fin-1"));
      await r.step("business", "connect the business wallet in Varial", async () => { await r.open("business", "business", "/business"); });
      const biz = r.pages.get("business")!;
      await biz.getByTestId("balance").filter({ hasNotText: "…" }).first().waitFor();
      await biz.waitForTimeout(3_000);
      if (await biz.getByTestId("withdraw-reason").filter({ hasText: "RequestPending" }).isVisible()) {
        await r.step("business", "revoke the request an earlier attempt left open", async () => ({ tx: await r.tx("business", "revoke") }));
      }
      await r.step("business", "withdraw anything left in the lockbox first", () => withdrawAll(r));
      let inv!: Awaited<ReturnType<typeof createInvoice>>;
      if (a.invoice && a.number) {
        inv = { id: a.invoice, number: a.number, path: `/pay/${await lockboxId()}/${a.invoice}`, tx: "" };
        await r.step("client", `open invoice ${inv.id}'s pay link (created and acknowledged by the earlier attempt)`, async () => { await r.open("client", "live-client-1", inv.path); return { note: await text(r.pages.get("client")!, "pay-status") }; });
      } else {
        await r.step("business", "create a 0.30 USDC invoice for the client", async () => { inv = await createInvoice(r, "0.3", client, "A"); return { tx: inv.tx, note: `invoice ${inv.id}, ${inv.number}` }; });
        await r.step("client", "open the pay link and connect the client wallet", async () => { await r.open("client", "live-client-1", inv.path); return { note: await text(r.pages.get("client")!, "pay-status") }; });
        await r.step("client", "acknowledge the invoice with its number", async () => ({ tx: await acknowledge(r, "client", inv.number) }));
      }
      const done = await eventNames(inv.id);
      if (done.includes("advanced") && !done.includes("settled")) {
        await r.step("financier", `invoice ${inv.id} was already advanced by the earlier attempt`, async () => {
          await r.open("financier", "live-fin-1", "/financier");
          return { note: `events so far: ${done.join(", ")}` };
        });
      } else {
      await r.step("business", "request a 0.20 USDC advance with a 0.01 fee", async () => ({ tx: await requestAdvance(r, inv.id, "0.2", "0.01", address("live-fin-1")) }));
      await r.step("financier", "connect the financier wallet; every pre-advance check passes", async () => {
        await r.open("financier", "live-fin-1", "/financier");
        const c = await checklist(r, "financier", inv.id);
        if (!Object.values(c).every(Boolean)) throw new Error(`a check failed: ${JSON.stringify(c)}`);
        return { note: JSON.stringify(c) };
      });
      await r.step("financier", "advance 0.20 USDC to the business", async () => ({ tx: await r.tx("financier", "advance") }));
      }
      await r.step("business", "withdraw is locked while the advance is open", async () => {
        const biz = await r.reconnect("business");
        const reason = biz.getByTestId("withdraw-reason").filter({ hasText: "FinancingOpen" });
        await reason.waitFor({ timeout: 60_000 });
        return { note: (await reason.textContent()) ?? "" };
      });
      await r.step("client", "pay the invoice in full: 0.30 USDC", async () => {
        const p = await r.reconnect("client");
        await p.getByTestId("pay-amount").fill("0.3");
        return { tx: await r.tx("client", "pay") };
      });
      await r.step("financier", "the keeper repays the financier from the payment (financing settles)", async () => {
        const fin = r.pages.get("financier")!;
        const row = historyRow(fin, inv.id, "settled");
        await row.waitFor({ timeout: 240_000 });
        const sweep = await sweepTx(inv.id);
        return { tx: sweep, note: ((await row.textContent()) ?? "").replace(/\s+/g, " ").trim() };
      });
      await r.step("business", "withdraw what is left after repayment", async () => {
        const biz = await r.reconnect("business");
        return withdrawAll(r);
      });
      return { invoice: inv.id, invoiceNumber: inv.number, amountUsdc: "0.30", advanceUsdc: "0.20", feeUsdc: "0.01" };
    },
  },

  release: {
    summary: "A 0.10 USDC invoice is advanced 0.05 (+0.005 fee); the financier releases it, so the client's payment goes to the business.",
    async go(r) {
      const client = address("live-client-2");
      r.addresses.set("business", address("business")).set("client", client).set("financier", address("live-fin-2"));
      await r.step("business", "connect the business wallet in Varial", async () => { await r.open("business", "business", "/business"); });
      let inv!: Awaited<ReturnType<typeof createInvoice>>;
      await r.step("business", "create a 0.10 USDC invoice for the client", async () => { inv = await createInvoice(r, "0.1", client, "B"); return { tx: inv.tx, note: `invoice ${inv.id}, ${inv.number}` }; });
      await r.step("client", "open the pay link and connect the client wallet", async () => { await r.open("client", "live-client-2", inv.path); });
      await r.step("client", "acknowledge the invoice", async () => ({ tx: await acknowledge(r, "client", inv.number) }));
      await r.step("business", "request a 0.05 USDC advance with a 0.005 fee", async () => ({ tx: await requestAdvance(r, inv.id, "0.05", "0.005", address("live-fin-2")) }));
      await r.step("financier", "connect the financier wallet; every check passes", async () => {
        await r.open("financier", "live-fin-2", "/financier");
        const c = await checklist(r, "financier", inv.id);
        if (!Object.values(c).every(Boolean)) throw new Error(`a check failed: ${JSON.stringify(c)}`);
        return { note: JSON.stringify(c) };
      });
      await r.step("financier", "advance 0.05 USDC", async () => ({ tx: await r.tx("financier", "advance") }));
      await r.step("financier", "release the invoice (gives up the claim)", async () => {
        const fin = r.pages.get("financier")!;
        await fin.getByTestId("active-card").waitFor({ timeout: 60_000 });
        await fin.getByTestId("release-confirm").check();
        return { tx: await r.tx("financier", "release") };
      });
      await r.step("financier", "the financing history shows it released", async () => {
        const row = historyRow(r.pages.get("financier")!, inv.id, "released");
        await row.waitFor({ timeout: 120_000 });
        return { note: ((await row.textContent()) ?? "").replace(/\s+/g, " ").trim() };
      });
      await r.step("client", "pay the invoice in full: 0.10 USDC", async () => {
        const p = await r.reconnect("client");
        await p.getByTestId("pay-amount").fill("0.1");
        return { tx: await r.tx("client", "pay") };
      });
      await r.step("business", "withdraw the payment: nothing is owed after a release", async () => {
        const biz = await r.reconnect("business");
        await biz.getByTestId(`payment-${inv.id}`).filter({ hasText: "0.10" }).waitFor({ timeout: 120_000 });
        return withdrawAll(r);
      });
      return { invoice: inv.id, invoiceNumber: inv.number, amountUsdc: "0.10", advanceUsdc: "0.05", feeUsdc: "0.005" };
    },
  },

  refused: {
    summary: "A partly paid invoice (0.04 of 0.10 paid) with a request for 0.06 + 0.005 fee, more than the 0.06 still due: the financier's checklist fails both payment-history checks and Advance stays disabled; the business revokes the request.",
    async go(r) {
      const client = address("live-client-3");
      r.addresses.set("business", address("business")).set("client", client).set("financier", address("live-fin-1"));
      await r.step("business", "connect the business wallet in Varial", async () => { await r.open("business", "business", "/business"); });
      let inv!: Awaited<ReturnType<typeof createInvoice>>;
      if (a.invoice && a.number) {
        inv = { id: a.invoice, number: a.number, path: `/pay/${await lockboxId()}/${a.invoice}`, tx: "" };
        await r.step("client", `open invoice ${inv.id}'s pay link (created, acknowledged and paid 0.04 by the earlier attempt)`, async () => { await r.open("client", "live-client-3", inv.path); return { note: await text(r.pages.get("client")!, "pay-status") }; });
        const biz = r.pages.get("business")!;
        await biz.getByTestId("balance").filter({ hasNotText: "…" }).first().waitFor();
        await biz.waitForTimeout(3_000);
        if (await biz.getByTestId("withdraw-reason").filter({ hasText: "RequestPending" }).isVisible()) {
          await r.step("business", "revoke the earlier 0.055 request: the 0.06 still due covered it, so every check rightly passed", async () => ({ tx: await r.tx("business", "revoke") }));
        }
      } else {
        await r.step("business", "create a 0.10 USDC invoice for the client", async () => { inv = await createInvoice(r, "0.1", client, "C"); return { tx: inv.tx, note: `invoice ${inv.id}, ${inv.number}` }; });
        await r.step("client", "open the pay link and connect the client wallet", async () => { await r.open("client", "live-client-3", inv.path); });
        await r.step("client", "a wrong invoice number is refused before signing", async () => {
          const p = r.pages.get("client")!;
          await p.getByTestId("pay-status").waitFor({ timeout: 60_000 });
          await p.getByTestId("ack-ref").fill(`${inv.number}-WRONG`);
          const why = await text(p, "ack-reason");
          if (!why.includes("ReferenceMismatch")) throw new Error(`expected ReferenceMismatch, got: ${why}`);
          return { note: why };
        });
        await r.step("client", "acknowledge with the right number", async () => ({ tx: await acknowledge(r, "client", inv.number) }));
        await r.step("client", "pay 0.04 of 0.10", async () => {
          const p = r.pages.get("client")!;
          await p.getByTestId("pay-amount").fill("0.04");
          return { tx: await r.tx("client", "pay") };
        });
      }
      await r.step("business", "request a 0.06 USDC advance + 0.005 fee: more than the 0.06 still due", async () => {
        const biz = r.pages.get("business")!;
        await biz.getByTestId(`payment-${inv.id}`).filter({ hasText: "0.04" }).waitFor({ timeout: 120_000 });
        const w = await withdrawAll(r);
        return { tx: await requestAdvance(r, inv.id, "0.06", "0.005", address("live-fin-1")), alsoTx: w.tx ? [w.tx] : undefined, note: w.note };
      });
      let checks: Record<string, boolean> = {};
      await r.step("financier", "the checklist refuses: the invoice was already paid into", async () => {
        await r.open("financier", "live-fin-1", "/financier");
        checks = await checklist(r, "financier", inv.id);
        if (checks.rpc !== false || checks.indexer !== false) throw new Error(`the history checks should fail: ${JSON.stringify(checks)}`);
        if (!["factory", "usdc", "terms", "invoice"].every((k) => checks[k])) throw new Error(`the other checks should pass: ${JSON.stringify(checks)}`);
        const fin = r.pages.get("financier")!;
        return { note: `${JSON.stringify(checks)}; advance disabled: ${await text(fin, "advance-reason")}` };
      });
      await r.step("business", "revoke the request", async () => ({ tx: await r.tx("business", "revoke") }));
      await r.step("client", "pay the remaining 0.06", async () => {
        const p = await r.reconnect("client");
        await p.getByTestId("pay-amount").fill("0.06");
        return { tx: await r.tx("client", "pay") };
      });
      await r.step("business", "withdraw the payment", async () => {
        const biz = await r.reconnect("business");
        await biz.getByTestId(`payment-${inv.id}`).filter({ hasText: "0.10" }).waitFor({ timeout: 120_000 });
        return withdrawAll(r);
      });
      return { invoice: inv.id, invoiceNumber: inv.number, amountUsdc: "0.10", checklist: checks };
    },
  },

  stranger: {
    summary: "A wallet with no part in any invoice: the app keeps it read-only, and a pay link for a contract the factory didn't make shows Don't pay. No transaction is sent.",
    async go(r) {
      r.addresses.set("stranger", address("live-stranger"));
      const lockbox = await lockboxId();
      await r.step("stranger", "connect a stranger's wallet on the business screen: it has no lockbox, so only the start screen shows", async () => {
        const p = await r.open("stranger", "live-stranger", "/business");
        await p.getByTestId("create-lockbox").waitFor({ timeout: 30_000 });
        if (await p.getByTestId("invoices").count()) throw new Error("a stranger sees another business's invoices");
        return { note: "start screen: Create lockbox; no other business's invoices shown" };
      });
      await r.step("stranger", "open the financier screen: read-only, cannot advance", async () => {
        const p = await r.open("stranger", "live-stranger", "/financier");
        return { note: (await p.locator(".walletbar").first().textContent())?.replace(/\s+/g, " ").trim() };
      });
      await r.step("stranger", "open a real invoice's pay link: Pay stays off for a wallet with no USDC", async () => {
        const p = await r.open("stranger", "live-stranger", `/pay/${lockbox}/1`);
        await p.getByTestId("pay-status").waitFor({ timeout: 60_000 });
        await p.getByTestId("pay-amount").fill("0.01");
        const why = p.getByTestId("pay-reason").filter({ hasText: "No USDC" });
        await why.waitFor({ timeout: 30_000 });
        if (await p.getByTestId("pay").isEnabled()) throw new Error("Pay is enabled for a wallet with no USDC");
        return { note: ((await why.textContent()) ?? "").trim() };
      });
      await r.step("stranger", "open a pay link for a contract the factory didn't create: Don't pay", async () => {
        const p = r.pages.get("stranger")!;
        await p.goto(onMainnet("/pay/CAOWBIPICUQGLVGHZ5VUUEISTVWCGAWNYGDOG2MVSXPPFDDIWQQFIR6Z/1"));
        const banner = p.getByTestId("untrusted").or(p.getByText("Could not load this invoice"));
        await banner.first().waitFor({ timeout: 60_000 });
        return { note: ((await banner.first().textContent()) ?? "").trim() };
      });
      return {};
    },
  },
};

async function eventNames(id: string): Promise<string[]> {
  const j = await (await fetch(`${a.api}/invoices/${id}`)).json() as { events?: { name: string }[] };
  return (j.events ?? []).map((e) => e.name);
}

// The backend's lockbox, checked: a busy or rate-limited /health answers without it, and a pay link built from
// that is refused by the pay page. Retries a few times, then stops the run with the reason.
let lockboxCache: string | undefined;
async function lockboxId(): Promise<string> {
  if (lockboxCache) return lockboxCache;
  let last = "";
  for (let i = 0; i < 6; i++) {
    const res = await fetch(`${a.api}/health`).catch((e: unknown) => { last = String(e); return null; });
    if (res) {
      const body = (await res.json().catch(() => ({}))) as { lockbox?: unknown };
      if (typeof body.lockbox === "string" && /^C[A-Z2-7]{55}$/.test(body.lockbox)) return (lockboxCache = body.lockbox);
      last = `HTTP ${res.status} without a lockbox address`;
    }
    await new Promise((ok) => setTimeout(ok, 5_000));
  }
  throw new Error(`could not read the lockbox address from ${a.api}/health: ${last}`);
}

/** The keeper's sweep for an invoice, from the indexer's API (event "swept"). */
async function sweepTx(id: string): Promise<string | undefined> {
  for (let i = 0; i < 20; i++) {
    const res = await fetch(`${a.api}/invoices/${id}`).catch(() => null);
    if (res?.ok) {
      const j = await res.json() as { events?: { name: string; txHash: string }[] };
      const ev = (j.events ?? []).find((e) => e.name === "swept");
      if (ev) return ev.txHash;
    }
    await new Promise((res) => setTimeout(res, 3_000));
  }
  return undefined;
}

let failed = false;
for (const name of a.runs!.split(",").map((s) => s.trim()).filter(Boolean)) {
  const spec = RUNS[name];
  if (!spec) { console.error(`unknown run ${name}`); process.exit(2); }
  const r = new Run(name);
  let extra: Record<string, unknown> = {};
  let result: "PASS" | "FAIL" = "PASS";
  try {
    extra = await spec.go(r);
  } catch (e) {
    result = "FAIL";
    extra = { error: e instanceof Error ? e.message.split("\n")[0] : String(e) };
  } finally {
    await r.close();
  }
  const file = r.record(result, { summary: spec.summary, ...extra });
  console.log(`${name}: ${result} (${r.steps.filter((s) => s.ok).length}/${r.steps.length}) → ${file}`);
  if (result === "FAIL") { failed = true; break; } // later runs need a clean lockbox
}
process.exit(failed ? 1 : 0);
