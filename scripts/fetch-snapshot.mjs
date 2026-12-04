#!/usr/bin/env node
// fetch-snapshot.mjs — builds data/snapshot.json with real due-diligence
// memos for the example tokens, using the same pipeline as the browser UI.
//
// Usage: node scripts/fetch-snapshot.mjs [--force]
// Env:   COINGECKO_API_KEY, COINGECKO_PLAN=demo|pro, SOLANA_RPC_URL
//
// Keyless CoinGecko is rate-limited, so CoinGecko calls are spaced >= 6.5s
// apart and every response is cached on disk (scripts/.cache/, 12h TTL).
// 429s get exponential backoff. Delete .cache or pass --force to refetch.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runPipeline, cgConfig, DEFAULT_RPCS } from "../dd-core.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CACHE_DIR = join(ROOT, "scripts", ".cache");
const CACHE_TTL_MS = 12 * 3600 * 1000;
const FORCE = process.argv.includes("--force");

const EXAMPLES = [
  { label: "JUP", input: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN" },
  { label: "BONK", input: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" },
  { label: "RAY", input: "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R" },
  { label: "PYTH", input: "HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3" },
  // Small-cap pick from GeckoTerminal trending (2026-12-04): BB84, ~$176k mcap,
  // ~$20k reserves — demonstrates the risk-flag path on a micro-cap.
  { label: "BB84 (trending micro-cap)", input: "BB843oCDKgqZyQXiGfF5RAHF1ZYsEBQx8oxGq5dPZqHq" },
];

// Load credentials from the environment, falling back to a local .env file
// (project root or parent workspace dir). The key is only ever read into
// memory here — it is never written to any project file or log.
async function loadEnvFile() {
  for (const p of [join(ROOT, ".env"), join(ROOT, "..", ".env")]) {
    try {
      const text = await readFile(p, "utf8");
      for (const line of text.split("\n")) {
        const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/);
        if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
      }
      return;
    } catch {}
  }
}
await loadEnvFile();

const cg = cgConfig({ apiKey: process.env.COINGECKO_API_KEY || "", plan: process.env.COINGECKO_PLAN || "" });
const rpcs = process.env.SOLANA_RPC_URL ? [process.env.SOLANA_RPC_URL, ...DEFAULT_RPCS] : DEFAULT_RPCS;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Per-tag pacing: keyless CoinGecko needs >= 6.5s between calls; with a key
// ~1.2s is safe. GeckoTerminal >= 1.5s, RPC >= 0.8s.
const lastCall = { cg: 0, gt: 0, rpc: 0 };
const MIN_GAP = { cg: cg.mode === "keyless" ? 6500 : 1200, gt: 1500, rpc: 800 };
console.log(`CoinGecko mode: ${cg.mode} (onchain via ${cg.useOnchain ? "CoinGecko /onchain" : "GeckoTerminal public API"})`);

async function cacheGet(key) {
  if (FORCE) return null;
  try {
    const raw = JSON.parse(await readFile(join(CACHE_DIR, key + ".json"), "utf8"));
    if (Date.now() - raw.at < CACHE_TTL_MS) return raw.data;
  } catch {}
  return null;
}
async function cacheSet(key, data) {
  await writeFile(join(CACHE_DIR, key + ".json"), JSON.stringify({ at: Date.now(), data }));
}

async function fetchJson(url, { headers = {}, method = "GET", body, tag = "cg" } = {}) {
  const key = createHash("sha256").update(method + " " + url + " " + JSON.stringify(body || {})).digest("hex").slice(0, 32);
  const cached = await cacheGet(key);
  if (cached) return { data: cached, status: 200, cached: true };
  let attempt = 0;
  while (true) {
    const wait = MIN_GAP[tag] - (Date.now() - lastCall[tag]);
    if (wait > 0) await sleep(wait);
    lastCall[tag] = Date.now();
    let res;
    try {
      res = await fetch(url, {
        method,
        headers: { accept: "application/json", ...(body ? { "content-type": "application/json" } : {}), ...headers },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      if (++attempt > 3) throw new Error(`Network error for ${url}: ${e.message}`);
      await sleep(2000 * attempt);
      continue;
    }
    if (res.status === 429) {
      // RPC: fail fast so the pipeline can move to the next endpoint and
      // degrade gracefully. CoinGecko/GeckoTerminal: patient backoff.
      const maxAttempts = tag === "rpc" ? 2 : 4;
      if (++attempt > maxAttempts) throw new Error(`HTTP 429 (rate limited) for ${url}`);
      const backoff = tag === "rpc" ? 4000 * attempt : 15000 * attempt;
      console.log(`  429 on ${tag} — backing off ${backoff / 1000}s (attempt ${attempt})`);
      await sleep(backoff);
      continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    const data = await res.json();
    await cacheSet(key, data);
    return { data, status: res.status };
  }
}

await mkdir(CACHE_DIR, { recursive: true });
await mkdir(join(ROOT, "data"), { recursive: true });

const cache = {};
const tokens = [];
for (const ex of EXAMPLES) {
  console.log(`\n=== ${ex.label} (${ex.input}) ===`);
  try {
    const memo = await runPipeline(ex.input, {
      fetchJson, cg, rpcs, cache,
      onStep: (s) => { if (s.status !== "running") console.log(`  [${s.status}] ${s.label} (${s.ms}ms) — ${s.summary}`); },
    });
    // strip heavy internals not needed by the UI
    delete memo.stats.daily; delete memo.stats.dailyReturns;
    if (memo.solStats) { delete memo.solStats.daily; delete memo.solStats.dailyReturns; }
    tokens.push(memo);
    console.log(`  → rating ${memo.rating.rating} (score ${memo.rating.score})`);
  } catch (e) {
    console.error(`  FAILED: ${e.message}`);
  }
}

const snapshot = {
  generatedAt: new Date().toISOString(),
  generator: "scripts/fetch-snapshot.mjs",
  coingeckoMode: cg.mode,
  note: "Real data fetched from CoinGecko (including /onchain endpoints when a key is configured), GeckoTerminal and Solana RPC. Every figure traces to an endpoint + fetch time in each token's Sources section.",
  tokens,
};
await writeFile(join(ROOT, "data", "snapshot.json"), JSON.stringify(snapshot, null, 2));
console.log(`\nWrote data/snapshot.json with ${tokens.length}/${EXAMPLES.length} tokens.`);
for (const t of tokens) console.log(` - ${t.token.symbol}: ${t.rating.rating} (score ${t.rating.score}), mcap ${t.token.marketCapUsd}, 7d ${t.stats.change7d?.toFixed(1)}%`);
