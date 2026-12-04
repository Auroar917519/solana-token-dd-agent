#!/usr/bin/env node
// screenshots.mjs — captures the three README screenshots with Playwright.
//
// Browser binary: playwright's bundled Chromium download is unreliable in
// this environment, so we point playwright-core at a local
// chrome-headless-shell build (override with CHROME_PATH). On a normal
// machine, `npx playwright install chromium` + removing executablePath
// works the same.
//
// Networking note (VM-only harness): headless Chrome in this VM cannot
// tunnel to external hosts, while Node can. We therefore intercept the
// external API/RPC requests and fulfill them via Node fetch, so the
// screenshots exercise the real UI logic with real live data. Real user
// browsers fetch these endpoints directly (CORS is open on all of them);
// the page code is unchanged.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "..", "package.json"));
const { chromium } = require("playwright-core");

const CHROME = process.env.CHROME_PATH ||
  "/home/hatch/workspace/coingecko-long-tail/chrome-headless-shell/linux-158.0.8127.107/chrome-headless-shell-linux64/chrome-headless-shell";
const PORT = 5174;
const server = spawn("node", [join(ROOT, "server.mjs"), String(PORT)], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await sleep(800);

const browser = await chromium.launch({ executablePath: CHROME, args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1.5 });

for (const pattern of [
  "**://api.coingecko.com/**", "**://pro-api.coingecko.com/**",
  "**://api.geckoterminal.com/**",
  "**://api.mainnet-beta.solana.com/**", "**://solana-rpc.publicnode.com/**",
]) {
  await page.route(pattern, async (route) => {
    const req = route.request();
    try {
      const res = await fetch(req.url(), {
        method: req.method(),
        headers: { "Content-Type": "application/json", accept: "application/json" },
        body: req.method() === "POST" ? req.postData() : undefined,
      });
      await route.fulfill({ status: res.status, contentType: "application/json", body: await res.text() });
    } catch (e) {
      await route.fulfill({ status: 502, contentType: "text/plain", body: String(e) });
    }
  });
}
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });

try {
  // 1. Home — snapshot example loaded
  await page.goto(`http://localhost:${PORT}/`, { waitUntil: "networkidle" });
  await page.waitForSelector(".chip", { timeout: 20000 });
  await page.waitForSelector(".memo-head h2", { timeout: 20000 });
  await sleep(600);
  await page.screenshot({ path: join(ROOT, "screenshots", "01-home.png") });
  console.log("01-home.png");

  // 2. Agent running — live DD on RAY, capture mid-trace
  await page.fill("#token-input", "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R");
  await page.click("#run-btn");
  await page.waitForFunction(() => document.querySelectorAll(".step").length >= 4, null, { timeout: 90000 });
  await sleep(300);
  await page.screenshot({ path: join(ROOT, "screenshots", "02-agent-running.png") });
  console.log("02-agent-running.png");

  // wait for the live run to finish (button re-enabled)
  await page.waitForFunction(() => !document.querySelector("#run-btn").disabled, null, { timeout: 240000 });
  const head = await page.textContent(".memo-head h2").catch(() => "(no memo)");
  console.log("live memo head:", head);
  const traceMode = await page.textContent("#trace-mode");
  console.log("trace mode:", traceMode);

  // 3. Memo page — BB84 micro-cap memo (shows risk flags), full memo element
  await page.click('.chip[data-sym="BB84"]');
  await sleep(500);
  await page.locator("#memo").screenshot({ path: join(ROOT, "screenshots", "03-memo.png") });
  console.log("03-memo.png");
  console.log("page errors:", errors.length ? errors : "none");
} finally {
  await browser.close();
  server.kill();
}
