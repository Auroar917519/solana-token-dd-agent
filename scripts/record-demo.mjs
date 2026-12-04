// Demo video recorder for Solana Token DD Agent (Playwright screencast).
// Produces video/raw.webm; captions/title are added afterwards with ffmpeg.
import { chromium } from 'playwright-core';
import { mkdir } from 'node:fs/promises';

const CHROME = process.env.CHROME_PATH || '/home/hatch/workspace/coingecko-long-tail/chrome-headless-shell/linux-158.0.8127.107/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE_URL || 'http://localhost:5173';

await mkdir('video', { recursive: true });
const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const context = await browser.newContext({
  viewport: { width: 1280, height: 720 },
  recordVideo: { dir: 'video', size: { width: 1280, height: 720 } },
});
const page = await context.newPage();

// Route external API/RPC through Node fetch (VM headless Chrome cannot tunnel).
for (const pattern of ['**://api.mainnet-beta.solana.com/**', '**://solana-rpc.publicnode.com/**', '**://api.coingecko.com/**', '**://api.geckoterminal.com/**']) {
  await page.route(pattern, async route => {
    const req = route.request();
    try {
      const res = await fetch(req.url(), {
        method: req.method(),
        headers: { 'Content-Type': 'application/json', accept: 'application/json' },
        body: req.method() === 'POST' ? req.postData() : undefined,
      });
      await route.fulfill({ status: res.status, contentType: 'application/json', body: await res.text() });
    } catch (e) {
      await route.fulfill({ status: 502, contentType: 'text/plain', body: String(e) });
    }
  });
}

const wait = ms => page.waitForTimeout(ms);
await page.goto(BASE, { waitUntil: 'networkidle' });
await page.waitForSelector('#memo-body .memo-head, #memo-body h2');
await wait(2600);

// Open the high-risk micro-cap example (BB84)
await page.click('#example-chips button[data-symbol="BB84"], #example-chips button:has-text("BB84")');
await wait(1800);
await page.mouse.wheel(0, 500);
await wait(2200);
await page.mouse.wheel(0, 620);
await wait(2600);
await page.mouse.wheel(0, 620);
await wait(2600);

// Ask the memo a question
await page.evaluate(() => document.querySelector('#qa-section').scrollIntoView({ block: 'center' }));
await wait(900);
await page.click('#qa-buttons button:has-text("biggest risk")');
await wait(2800);

// Run a live DD on Raydium by mint address
await page.evaluate(() => window.scrollTo(0, 0));
await wait(700);
await page.fill('#token-input', '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R');
await wait(500);
await page.click('#run-btn');
await page.waitForSelector('#memo-body .memo-head, #memo-body h2', { timeout: 120000 });
await wait(2400);
await page.mouse.wheel(0, 560);
await wait(2400);
await page.evaluate(() => {
  const els = [...document.querySelectorAll('#memo-body h3, #memo-body h2')];
  const s = els.find(e => /sources/i.test(e.textContent));
  if (s) s.scrollIntoView({ block: 'start' });
});
await wait(2600);

await context.close();
await browser.close();
console.log('recorded');
