// Mock test: holder-concentration endpoint failover (MagicBlock first for
// getTokenLargestAccounts). Run: node test-rpc-failover.mjs
import { runPipeline, cgConfig, DEFAULT_RPCS, orderRpcsForMethod } from "./dd-core.js";

const ADDR = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const day = 86400000, t0 = Date.now() - 30 * day;
const prices = Array.from({ length: 31 }, (_, i) => [t0 + i * day, 1 + i * 0.01]);
const vols = Array.from({ length: 31 }, (_, i) => [t0 + i * day, 1000000]);

let rpcMode = "magicblock-ok"; // | "all-fail" | "user-ok"
const calls = [];
async function fetchJson(url, opts = {}) {
  const u = String(url);
  if (u.includes("/top_holders")) {
    return { data: { data: { attributes: { holders: [
      { rank: 1, address: "HolderA", percentage: "20.5" },
      { rank: 2, address: "HolderB", percentage: "10.25" },
      { rank: 3, address: "HolderC", percentage: "5.0" },
    ] } } }, status: 200 };
  }
  if (u.includes("/networks/solana/tokens/") && u.includes("/pools")) {
    return { data: { data: [{ attributes: { name: "JUP/SOL", address: "pool1", reserve_in_usd: "5000000", volume_usd: { h24: "1000000" }, price_change_percentage: { h24: "1.2" }, pool_created_at: "2024-01-01T00:00:00Z" }, relationships: { dex: { data: { id: "raydium" } } } }] }, status: 200 };
  }
  if (u.includes("/networks/solana/tokens/")) {
    return { data: { data: { attributes: { name: "Jupiter", symbol: "JUP", coingecko_coin_id: "jupiter-exchange-solana", total_reserve_in_usd: "5000000", fdv_usd: "1000000000", price_usd: "1.3", market_cap_usd: "900000000", normalized_total_supply: "1000" } } }, status: 200 };
  }
  if (u.includes("/market_chart")) return { data: { prices, total_volumes: vols }, status: 200 };
  if (u.includes("/coins/categories/list")) return { data: [{ category_id: "decentralized-exchange", name: "Decentralized Exchange (DEX)" }], status: 200 };
  if (u.includes("/coins/markets")) return { data: [{ id: "raydium", name: "Raydium", symbol: "ray", market_cap: 5e8, current_price: 2, price_change_percentage_7d_in_currency: 3.1 }], status: 200 };
  if (u.includes("/coins/jupiter-exchange-solana")) {
    return { data: { name: "Jupiter", symbol: "jup", categories: ["Decentralized Exchange (DEX)"], platforms: { solana: ADDR }, market_data: { current_price: { usd: 1.3 }, market_cap: { usd: 9e8 }, fully_diluted_valuation: { usd: 1e9 }, circulating_supply: 700, total_supply: 1000, ath: { usd: 2 } } }, status: 200 };
  }
  // RPC POSTs
  const host = new URL(u).host;
  const method = opts.body?.method;
  calls.push(`${host}:${method}`);
  if (method === "getAccountInfo") {
    return { data: { result: { value: { data: { parsed: { info: { mintAuthority: null, freezeAuthority: null, decimals: 0, supply: "1000" } } } } } }, status: 200 };
  }
  if (method === "getTokenLargestAccounts") {
    if (rpcMode === "all-fail") {
      if (host.includes("publicnode")) return { data: { error: { code: -32602, message: "Request blocked" } }, status: 200 };
      throw new Error(`HTTP 429 rate-limited by ${host}`);
    }
    if (rpcMode === "user-ok" && host === "my.rpc.example") {
      return { data: { result: { value: [{ address: "a1", uiAmount: 100 }] } }, status: 200 };
    }
    if (host.includes("magicblock")) {
      const value = Array.from({ length: 20 }, (_, i) => ({ address: `acct${i}`, uiAmount: i < 10 ? 42 : 5 }));
      return { data: { result: { value } }, status: 200 };
    }
    if (host.includes("publicnode")) return { data: { error: { code: -32602, message: "Request blocked" } }, status: 200 };
    throw new Error(`HTTP 429 rate-limited by ${host}`);
  }
  throw new Error(`unstubbed ${u}`);
}

const assert = (cond, msg) => { if (!cond) { console.error("FAIL:", msg); process.exit(1); } console.log("ok -", msg); };

// Unit: ordering
assert(orderRpcsForMethod("getTokenLargestAccounts", DEFAULT_RPCS)[0].includes("magicblock"), "magicblock first for getTokenLargestAccounts");
assert(orderRpcsForMethod("getAccountInfo", DEFAULT_RPCS)[0].includes("mainnet-beta"), "default order kept for getAccountInfo");
assert(orderRpcsForMethod("getTokenLargestAccounts", ["https://my.rpc.example", ...DEFAULT_RPCS])[0] === "https://my.rpc.example", "user RPC stays first");

// Scenario A: magicblock serves
calls.length = 0; rpcMode = "magicblock-ok";
let m = await runPipeline(ADDR, { fetchJson, cg: cgConfig(), rpcs: DEFAULT_RPCS });
assert(Math.abs(m.control.top10SharePct - 42) < 0.01, `top10 share computed = ${m.control.top10SharePct}%`);
assert(m.sources.some(s => s.endpoint.includes("rpc.magicblock.app")), "source names magicblock host");
assert(!m.unknowns.some(x => x.includes("Holder concentration unavailable")), "no holder-concentration unknown");
assert(m.flags.some(f => f.title.includes("elevated")), "42% -> medium concentration flag");
assert(calls.findIndex(c => c.includes("magicblock:getTokenLargestAccounts")) < calls.findIndex(c => c.includes("publicnode:getTokenLargestAccounts")) || !calls.some(c => c.includes("publicnode:getTokenLargestAccounts")), "magicblock tried before publicnode for largest");

// Scenario B: all fail -> honest unknown, tried list present
calls.length = 0; rpcMode = "all-fail";
m = await runPipeline(ADDR, { fetchJson, cg: cgConfig(), rpcs: DEFAULT_RPCS });
assert(m.control.top10SharePct === null, "all-fail -> top10 null");
const unk = m.unknowns.find(x => x.includes("Holder concentration unavailable"));
assert(unk && unk.includes("tried: rpc.magicblock.app"), "unknown lists tried hosts, magicblock first");
assert(m.flags.some(f => f.severity === "unknown" && f.title.includes("Holder concentration")), "unknown flag present");

// Scenario C: user RPC first and serves
calls.length = 0; rpcMode = "user-ok";
m = await runPipeline(ADDR, { fetchJson, cg: cgConfig(), rpcs: ["https://my.rpc.example", ...DEFAULT_RPCS] });
assert(m.sources.some(s => s.endpoint.includes("my.rpc.example")), "user RPC used for largest");
assert(Math.abs(m.control.top10SharePct - 10) < 0.01, `user RPC top10 = ${m.control.top10SharePct}%`);

// Scenario D: CoinGecko key present -> /onchain top_holders wins, RPC not needed for concentration
calls.length = 0; rpcMode = "all-fail";
m = await runPipeline(ADDR, { fetchJson, cg: cgConfig({ apiKey: "CG-test", plan: "pro" }), rpcs: DEFAULT_RPCS });
assert(Math.abs(m.control.top10SharePct - 35.75) < 0.01, `onchain top10 = ${m.control.top10SharePct}%`);
assert(m.control.top10Source === "CoinGecko /onchain top_holders", "source is CoinGecko top_holders");
assert(m.sources.some(s => s.endpoint.includes("/top_holders")), "source table lists top_holders endpoint");
assert(!calls.some(c => c.includes("getTokenLargestAccounts")), "RPC largest not called when onchain serves");
assert(m.flags.some(f => f.title.includes("elevated") && f.source.includes("top_holders")), "flag cites top_holders source");

console.log("ALL PASS");
