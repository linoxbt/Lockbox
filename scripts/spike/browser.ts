// Spike check 6 runner: bundles browser/pay.ts, serves it locally, opens it in
// headless Chromium and clicks Pay. A testnet keypair module is injected into
// Stellar Wallets Kit, because a headless browser has no wallet extension.
// Everything else (W handling, transaction building, kit signing, submit) is
// the real browser code path.
//
//   SPIKE_SECRET=S... node scripts/spike/browser.ts --sac <C> --w <W> --amount <stroops>
// Prints the tx hash on success; exits 1 on failure.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, "..", "..", "spike-out", "browser");
const { values: a } = parseArgs({ options: { sac: { type: "string" }, w: { type: "string" }, amount: { type: "string" } } });
const secret = process.env.SPIKE_SECRET;
if (!a.sac || !a.w || !a.amount || !secret) {
  console.error("usage: SPIKE_SECRET=S... browser.ts --sac C... --w W... --amount <stroops>");
  process.exit(2);
}

await build({
  entryPoints: [join(here, "browser", "pay.ts")],
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "es2022",
  outfile: join(outDir, "pay.js"),
  define: { global: "globalThis", "process.env.NODE_ENV": '"production"' },
  logLevel: "warning",
});

const files: Record<string, [string, string]> = {
  "/": [join(here, "browser", "index.html"), "text/html"],
  "/pay.js": [join(outDir, "pay.js"), "text/javascript"],
};
const server = createServer(async (req, res) => {
  const f = files[new URL(req.url ?? "/", "http://x").pathname];
  if (!f) { res.writeHead(404).end(); return; }
  res.writeHead(200, { "content-type": f[1] }).end(await readFile(f[0]));
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const port = (server.address() as { port: number }).port;

// Playwright is preinstalled in this environment rather than a project dependency.
const { chromium } = createRequire(import.meta.url)("playwright");
const browser = await chromium.launch();
let code = 1;
try {
  const page = await browser.newPage();
  page.on("pageerror", (e: Error) => console.error("pageerror:", e.message));
  await page.addInitScript((s: string) => { (window as unknown as { __spikeKeypair: string }).__spikeKeypair = s; }, secret);
  await page.goto(`http://127.0.0.1:${port}/?sac=${a.sac}&w=${a.w}&amount=${a.amount}`);
  await page.waitForSelector("#ready:text('ready')", { timeout: 30_000 });
  await page.click("#pay");
  await page.waitForFunction(() => (window as unknown as { __spikeResult?: unknown }).__spikeResult, null, { timeout: 120_000 });
  const result = await page.evaluate(() => (window as unknown as { __spikeResult: { ok: boolean; hash?: string; error?: string } }).__spikeResult);
  console.error(await page.textContent("#log"));
  if (result.ok) { console.log(result.hash); code = 0; }
  else console.error(`browser payment failed: ${result.error}`);
} finally {
  await browser.close();
  server.close();
}
process.exit(code);
