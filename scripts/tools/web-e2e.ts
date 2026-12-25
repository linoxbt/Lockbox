// End-to-end check of the web app against testnet, in headless Chromium.
//
// Drives the real pages with the real contract and indexer. The only stand-in
// is the wallet: a headless browser has no extension, so each page gets a
// testnet secret as window.__lockboxTestSecret, which adds a local keypair
// module to Stellar Wallets Kit (web/lib/wallet.tsx). Secrets come from the
// environment and are never written anywhere.
//
//   BUSINESS_SECRET=S... CLIENT_SECRET=S... FINANCIER_SECRET=S... \
//     node scripts/tools/web-e2e.ts [--web http://localhost:3000] [--shots dir]
//
// Run it through scripts/web-e2e.sh, which reads the secrets from the local
// Stellar CLI config. It needs the web app and the indexer running.
//
// Flow (leaves the lockbox with no open request or financing). Costs the
// financier 0.5 testnet USDC per run (the released advance).
//   A. Partly paid invoice: business creates it, client acknowledges and pays
//      2 of 6, business requests an advance on it anyway. The financier's
//      checklist fails both history checks and Advance stays disabled. Revoke.
//   B. Clean invoice: client acknowledges only, business requests 4 + 0.2 fee,
//      every check passes, financier advances. Withdraw is locked
//      (FinancingOpen). Client pays 6 in full; the keeper sweeps 4.2 to the
//      financier; the financing settles; the business withdraws the rest.
//   C. Release: a 1 USDC invoice is advanced 0.5 and the financier releases it.
//   D. A pay link for a contract the factory didn't create shows "don't pay".
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { chromium, type Browser, type Page } from "playwright";

const { values: a } = parseArgs({
  options: { web: { type: "string", default: "http://localhost:3000" }, shots: { type: "string" } },
});
const env = (k: string): string => {
  const v = process.env[k];
  if (!v) { console.error(`missing ${k}`); process.exit(2); }
  return v;
};
const secrets = { business: env("BUSINESS_SECRET"), client: env("CLIENT_SECRET"), financier: env("FINANCIER_SECRET") };
const WEB = a.web!;
if (a.shots) mkdirSync(a.shots, { recursive: true });

declare global {
  interface Window { __lockboxTestSecret?: string }
}

const TX = 90_000;
let step = 0;
const log = (m: string) => console.log(`[${++step}] ${m}`);

async function open(browser: Browser, secret: string | null, path: string): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.error("  pageerror:", e.message));
  page.on("console", (m) => { if (m.type() === "error" && !m.text().startsWith("Failed to load resource")) console.error("  console:", m.text()); });
  page.on("response", (r) => { if (r.status() >= 400) console.error(`  HTTP ${r.status()} ${r.url()}`); });
  if (secret) await page.addInitScript((s: string) => { window.__lockboxTestSecret = s; }, secret);
  await nav(page, path, !!secret);
  return page;
}

/** Full navigation. The app reconnects the saved wallet after a load (D-078); connect only if it hasn't yet. */
async function nav(page: Page, path: string, connect = true) {
  await page.goto(WEB + path);
  if (connect) {
    const signed = page.getByText("Signed in as");
    const button = page.getByTestId("connect");
    await signed.or(button).first().waitFor();
    if (!(await signed.isVisible())) {
      await button.click();
      await signed.waitFor();
    }
  }
}

/**
 * Clicks a TxButton and waits for its outcome; throws with the shown error.
 * Success is read from the session activity log, because some cards unmount
 * once their action succeeds (web/components/activity.tsx).
 */
async function tx(page: Page, testId: string): Promise<string> {
  const btn = page.getByTestId(testId);
  await btn.waitFor();
  const reason = page.getByTestId(`${testId}-reason`);
  // Some reasons are transient (the payment history catching up with a new
  // invoice clears within a poll or two): give them time before failing.
  if (await reason.isVisible()) await reason.waitFor({ state: "hidden", timeout: 30_000 }).catch(() => {});
  if (await reason.isVisible()) throw new Error(`${testId} is disabled: ${await reason.textContent()}`);
  const logged = page.getByTestId(`activity-${testId}`);
  const before = await logged.count();
  await btn.click();
  const err = page.getByTestId(`${testId}-err`);
  await page.waitForFunction(
    ([id, n]: readonly [string, string]) => document.querySelectorAll(`[data-testid="activity-${id}"]`).length > Number(n) ||
      !!document.querySelector(`[data-testid="${id}-err"]`),
    [testId, String(before)] as const,
    { timeout: TX },
  );
  if (await err.isVisible()) throw new Error(`${testId} failed: ${await err.textContent()}`);
  return (await logged.first().locator("a").getAttribute("data-tx")) ?? "?";
}

async function shot(page: Page, name: string) {
  if (a.shots) await page.screenshot({ path: join(a.shots, `${name}.png`), fullPage: true });
}

const browser = await chromium.launch();
let failed = false;
const text = async (page: Page, testId: string) => ((await page.getByTestId(testId).textContent()) ?? "").replace(/\s+/g, " ").trim();

/** Business: create an invoice for the client; returns its id and pay path. */
let invoiceNo = 0;
const RUN = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
async function createInvoice(biz: Page, amount: string): Promise<{ id: string; path: string; number: string }> {
  const number = `E2E-${RUN}-${++invoiceNo}`;
  await biz.getByTestId("new-amount").fill(amount);
  await biz.getByTestId("new-ref").fill(number);
  log(`business creates a ${amount} USDC invoice: ${await tx(biz, "create")}`);
  const link = await biz.getByTestId("paylink").getAttribute("href");
  if (!link) throw new Error("no pay link");
  // Pay links carry their network (?network=testnet, D-056): the id is the last part of the path.
  const path = new URL(link).pathname;
  return { id: path.split("/").pop()!, path, number };
}

/** Business: withdraw the whole balance if there is one and nothing locks it. */
async function withdrawAll(biz: Page, why: string) {
  await biz.getByTestId("balance").filter({ hasNotText: "…" }).waitFor();
  await biz.waitForTimeout(300);
  const reason = biz.getByTestId("withdraw-reason");
  if (await reason.isVisible()) return log(`withdraw skipped (${why}): ${await reason.textContent()}`);
  log(`business withdraws ${await text(biz, "balance")} (${why}): ${await tx(biz, "withdraw")}`);
}

/**
 * A run that failed halfway can leave a request or a financing open, which locks the lockbox and changes what the
 * business desk shows, so the next run would fail too. Close them first, through the app: the business revokes a
 * request, the financier releases a financing (testnet USDC only; web-e2e.sh refuses mainnet).
 */
async function leftovers(biz: Page, fin: Page) {
  await biz.getByTestId("balance").filter({ hasNotText: "…" }).waitFor();
  await biz.waitForTimeout(300);
  const reason = biz.getByTestId("withdraw-reason");
  const why = (await reason.isVisible()) ? ((await reason.textContent()) ?? "") : "";
  if (/RequestPending/.test(why)) log(`leftover request: business revokes: ${await tx(biz, "revoke")}`);
  if (/FinancingOpen/.test(why)) {
    await fin.getByTestId("active-card").waitFor({ timeout: 30_000 });
    await fin.getByTestId("release-confirm").check();
    log(`leftover financing: financier releases: ${await tx(fin, "release")}`);
  }
  if (why) await unlocked(biz);
}

/** Business: open an invoice's detail and request an advance. */
async function request(biz: Page, id: string, principal: string, fee: string) {
  const detail = biz.getByTestId("detail").filter({ hasText: `Invoice ${id}:` });
  if (!(await detail.isVisible())) await biz.getByTestId(`invoice-${id}`).getByRole("button", { name: "details" }).click();
  await detail.waitFor();
  await biz.getByTestId("principal").fill(principal);
  await biz.getByTestId("fee").fill(fee);
  log(`business requests ${principal} + ${fee} fee on invoice ${id}: ${await tx(biz, "request")}`);
}

/** Financier: wait for the checklist for this invoice, return pass/fail per check. */
async function checklist(fin: Page, id: string): Promise<Record<string, boolean>> {
  await fin.getByTestId("request-card").filter({ hasText: `invoice ${id}` }).waitFor({ timeout: 30_000 });
  await fin.getByTestId("check-indexer").waitFor({ timeout: 90_000 });
  const out: Record<string, boolean> = {};
  for (const li of await fin.getByTestId("checklist").locator("li").all()) {
    out[(await li.getAttribute("data-testid"))!.replace("check-", "")] = (await li.getAttribute("data-ok")) === "true";
  }
  return out;
}

/** The financier's history row for one invoice and event. */
const historyRow = (fin: Page, id: string, label: string) =>
  fin.getByTestId("history").locator("tr")
    .filter({ has: fin.locator("td:nth-child(2)", { hasText: new RegExp(`^${id}$`) }) })
    .filter({ hasText: label });

/** Waits until the business screen no longer shows a financing or request lock. */
async function unlocked(biz: Page) {
  await biz.waitForFunction(() => !/FinancingOpen|RequestPending/.test(
    document.querySelector('[data-testid="withdraw-reason"]')?.textContent ?? ""), null, { timeout: 60_000 });
}

try {
  const biz = await open(browser, secrets.business, "/business");
  const cli = await open(browser, secrets.client, "/business"); // navigates to pay links below
  const fin = await open(browser, secrets.financier, "/financier");
  // A reload keeps the wallet connected, without a click (D-078).
  await fin.reload();
  await fin.getByText("Signed in as").waitFor({ timeout: 20_000 });
  console.log("[0] wallet kept across a reload");
  await fin.getByTestId("book").waitFor();
  await leftovers(biz, fin);
  await withdrawAll(biz, "start clean");

  // A. Partly paid invoice: the checklist must refuse it.
  const A = await createInvoice(biz, "6");
  const reqReason = await biz.getByTestId("request-reason").textContent();
  if (!reqReason?.includes("NotAcknowledged")) throw new Error(`expected NotAcknowledged reason, got: ${reqReason}`);
  log(`request disabled before acknowledgement: "${reqReason}"`);
  await nav(cli, A.path);
  await cli.getByTestId("pay-status").waitFor();
  if (await cli.getByTestId("untrusted").isVisible()) throw new Error("genuine lockbox flagged as untrusted");
  await cli.getByTestId("ack-ref").fill(`${A.number}-WRONG`);
  const mismatch = await text(cli, "ack-reason");
  if (!mismatch.includes("ReferenceMismatch")) throw new Error(`expected a reference mismatch, got: ${mismatch}`);
  log(`acknowledge disabled with the wrong invoice number: "${mismatch}"`);
  await cli.getByTestId("ack-ref").fill(A.number);
  await cli.getByTestId("ack-ref-ok").waitFor();
  log(`client acknowledges invoice ${A.id}: ${await tx(cli, "ack")}`);
  await cli.getByTestId("pay-amount").fill("2");
  log(`client pays 2 of 6: ${await tx(cli, "pay")}`);
  await cli.getByTestId("pay-status").filter({ hasText: "2.00 of 6.00 paid" }).waitFor({ timeout: 60_000 });
  log(`pay page: "${await text(cli, "pay-status")}"`);
  await shot(cli, "a-client-partial");
  await biz.getByTestId(`payment-${A.id}`).filter({ hasText: "2.00" }).waitFor({ timeout: 60_000 });
  log(`business table: "${await text(biz, `payment-${A.id}`)}"`);
  await biz.getByTestId("balance-warning").waitFor({ timeout: 15_000 });
  log(`balance warning: "${await text(biz, "balance-warning")}"`);
  await withdrawAll(biz, "as the warning says");
  await biz.getByTestId("balance-warning").waitFor({ state: "hidden", timeout: 30_000 });
  await biz.getByTestId("principal").fill("99");
  const capReason = await biz.getByTestId("request-reason").textContent();
  if (!capReason?.includes("AdvanceTooLarge")) throw new Error(`expected cap reason, got: ${capReason}`);
  log(`over-cap advance blocked in the UI: "${capReason}"`);
  await request(biz, A.id, "4", "0.2");
  await biz.getByTestId("withdraw-reason").filter({ hasText: "RequestPending" }).waitFor({ timeout: 30_000 });
  log(`withdraw locked: "${await biz.getByTestId("withdraw-reason").textContent()}"`);
  const ca = await checklist(fin, A.id);
  log(`checklist on the partly paid invoice: ${JSON.stringify(ca)}`);
  if (ca.rpc !== false || ca.indexer !== false) throw new Error("history checks should fail on a paid invoice");
  if (!["factory", "usdc", "terms", "invoice"].every((k) => ca[k])) throw new Error("the other checks should pass");
  log(`advance disabled: "${await fin.getByTestId("advance-reason").textContent()}"`);
  log(`  rpc check: ${await fin.getByTestId("check-rpc").locator(".small").textContent()}`);
  await shot(fin, "a-financier-blocked");
  log(`business revokes: ${await tx(biz, "revoke")}`);
  await fin.getByTestId("no-request").waitFor({ timeout: 30_000 });

  // B. Clean invoice: advance, client pays, keeper sweeps, settles.
  const B = await createInvoice(biz, "6");
  await nav(cli, B.path);
  await cli.getByTestId("ack-ref").fill(B.number);
  await cli.getByTestId("ack-ref-ok").waitFor();
  log(`client acknowledges invoice ${B.id}: ${await tx(cli, "ack")}`);
  await biz.getByTestId("request-reason").waitFor({ state: "hidden", timeout: 30_000 });
  await request(biz, B.id, "4", "0.2");
  const cb = await checklist(fin, B.id);
  log(`checklist on the clean invoice: ${JSON.stringify(cb)}`);
  if (!Object.values(cb).every(Boolean)) throw new Error("all checks should pass");
  await shot(fin, "b-financier-ready");
  log(`financier advances 4 USDC: ${await tx(fin, "advance")}`);
  await fin.getByTestId("active-card").waitFor({ timeout: 30_000 });
  await biz.getByTestId("withdraw-reason").filter({ hasText: "FinancingOpen" }).waitFor({ timeout: 30_000 });
  log(`business withdraw locked: "${await biz.getByTestId("withdraw-reason").textContent()}"`);
  await cli.getByTestId("pay-amount").fill("6");
  log(`client pays 6 in full: ${await tx(cli, "pay")}`);
  log("waiting for the keeper to sweep…");
  const settledRow = historyRow(fin, B.id, "settled");
  await settledRow.waitFor({ timeout: 120_000 });
  log(`financing history: "${((await settledRow.textContent()) ?? "").replace(/\s+/g, " ").trim()}"`);
  await fin.getByTestId("no-request").waitFor({ timeout: 30_000 });
  await shot(fin, "b-financier-settled");
  await unlocked(biz);
  await withdrawAll(biz, "what is left after repayment");

  // C. Release.
  const C = await createInvoice(biz, "1");
  await nav(cli, C.path);
  await cli.getByTestId("ack-ref").fill(C.number);
  await cli.getByTestId("ack-ref-ok").waitFor();
  log(`client acknowledges invoice ${C.id}: ${await tx(cli, "ack")}`);
  await biz.getByTestId("request-reason").waitFor({ state: "hidden", timeout: 30_000 });
  await request(biz, C.id, "0.5", "0.05");
  const cc = await checklist(fin, C.id);
  if (!Object.values(cc).every(Boolean)) throw new Error(`all checks should pass: ${JSON.stringify(cc)}`);
  log(`financier advances 0.5 USDC: ${await tx(fin, "advance")}`);
  await fin.getByTestId("active-card").waitFor({ timeout: 30_000 });
  log(`owed: ${await text(fin, "owed")}`);
  await fin.getByTestId("release-confirm").check();
  log(`financier releases: ${await tx(fin, "release")}`);
  const releasedRow = historyRow(fin, C.id, "released");
  await releasedRow.waitFor({ timeout: 60_000 });
  log(`financing history: "${((await releasedRow.textContent()) ?? "").replace(/\s+/g, " ").trim()}"`);
  await unlocked(biz);
  log("the business screen shows the lockbox unlocked");

  // D. A pay link for a contract the factory didn't create.
  const fakeId = process.env.FAKE_LOCKBOX ?? "CAOWBIPICUQGLVGHZ5VUUEISTVWCGAWNYGDOG2MVSXPPFDDIWQQFIR6Z";
  const fake = await open(browser, null, `/pay/${fakeId}/1`);
  const banner = fake.getByTestId("untrusted").or(fake.getByText("Can't check this invoice"));
  await banner.waitFor({ timeout: 30_000 });
  log(`untrusted link: "${((await banner.textContent()) ?? "").trim()}"`);
  await shot(fake, "d-untrusted");
  // The invoice page with that contract named in its URL: refused the same way, with no QR code or address.
  const forged = await open(browser, null, `/invoices/1?lockbox=${fakeId}`);
  await forged.getByTestId("untrusted").waitFor({ timeout: 30_000 });
  if (await forged.locator("main svg[role=img][aria-label*=QR], main .qr").count()) throw new Error("forged invoice link shows a QR code");
  log("forged invoice link refused");
  await forged.close();
  await shot(biz, "e-business-end");

  console.log("web e2e: PASS");
} catch (e) {
  failed = true;
  console.error("web e2e: FAIL:", e instanceof Error ? e.message : e);
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
