// dd-core.js — shared due-diligence pipeline for the Solana Token DD Agent.
// Used by both the browser UI (app.js) and the Node snapshot builder
// (scripts/fetch-snapshot.mjs) so live runs and snapshots compute identically.
//
// Data sources:
//  - CoinGecko public API (no key required; demo/pro key supported)
//  - GeckoTerminal public API (CoinGecko's onchain data layer; used when no
//    CoinGecko key is present, since /onchain endpoints require a key)
//  - Solana JSON-RPC (public endpoints by default, SOLANA_RPC_URL override)

export const GT_BASE = "https://api.geckoterminal.com/api/v2";
export const DEFAULT_RPCS = [
  "https://api.mainnet-beta.solana.com",
  "https://solana-rpc.publicnode.com",
  // Keyless endpoint that serves getTokenLargestAccounts (the method is
  // disabled on Solana's official public endpoint and blocked on
  // PublicNode's keyless tier). Tried first for that method; see
  // orderRpcsForMethod.
  "https://rpc.magicblock.app/mainnet",
];

// Endpoint order per method. getTokenLargestAccounts is disabled on the
// official public endpoint and refused by PublicNode keyless, so the
// keyless endpoint known to serve it goes first for that method. A
// user-supplied endpoint (SOLANA_RPC_URL, prepended by callers) always
// stays first.
export function orderRpcsForMethod(method, rpcs) {
  if (method !== "getTokenLargestAccounts") return rpcs;
  const userFirst = rpcs.length && !DEFAULT_RPCS.includes(rpcs[0]) ? [rpcs[0]] : [];
  const rest = rpcs.filter((r) => !userFirst.includes(r));
  return [
    ...userFirst,
    ...rest.filter((r) => r.includes("magicblock")),
    ...rest.filter((r) => !r.includes("magicblock")),
  ];
}

export function cgConfig({ apiKey = "", plan = "" } = {}) {
  // With a key, onchain DEX data comes from CoinGecko's /onchain endpoints.
  // Keyless, it falls back to the public GeckoTerminal API (the same
  // underlying onchain data layer), because /onchain requires a key.
  if (plan === "pro" && apiKey) {
    return { base: "https://pro-api.coingecko.com/api/v3", headers: { "x-cg-pro-api-key": apiKey }, mode: "pro-key", useOnchain: true };
  }
  if (apiKey) {
    return { base: "https://api.coingecko.com/api/v3", headers: { "x-cg-demo-api-key": apiKey }, mode: "demo-key", useOnchain: true };
  }
  return { base: "https://api.coingecko.com/api/v3", headers: {}, mode: "keyless", useOnchain: false };
}

// ---------- formatting helpers ----------
export const fmtUsd = (v, digits) => {
  if (v == null || !isFinite(v)) return "n/a";
  const d = digits ?? (Math.abs(v) >= 1000 ? 0 : Math.abs(v) >= 1 ? 2 : 6);
  return "$" + Number(v).toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: 0 });
};
export const fmtNum = (v, d = 2) => (v == null || !isFinite(v) ? "n/a" : Number(v).toLocaleString("en-US", { maximumFractionDigits: d }));
export const fmtPct = (v, d = 1) => (v == null || !isFinite(v) ? "n/a" : (v >= 0 ? "+" : "") + Number(v).toFixed(d) + "%");
export const fmtPrice = (v) => {
  if (v == null || !isFinite(v)) return "n/a";
  if (v >= 1) return "$" + v.toLocaleString("en-US", { maximumFractionDigits: 4 });
  if (v >= 0.01) return "$" + v.toFixed(4);
  return "$" + v.toPrecision(3);
};
export const shortAddr = (a) => (a ? a.slice(0, 4) + "…" + a.slice(-4) : "n/a");
export const isSolanaAddress = (s) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test((s || "").trim());

// ---------- statistics ----------
export function resampleDaily(series) {
  // series: [[tsMs, value], ...] -> [{day:'YYYY-MM-DD', ts, value}] last point per UTC day
  const byDay = new Map();
  for (const [ts, v] of series || []) {
    if (!isFinite(v)) continue;
    const day = new Date(ts).toISOString().slice(0, 10);
    byDay.set(day, { day, ts, value: v });
  }
  return [...byDay.values()].sort((a, b) => a.ts - b.ts);
}
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN);
const stdev = (a) => {
  if (a.length < 2) return NaN;
  const m = mean(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1));
};
const median = (a) => {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

export function computePriceStats(prices, volumes) {
  const daily = resampleDaily(prices);
  const dvol = resampleDaily(volumes);
  const out = { points: daily.length, change7d: null, change30d: null, dailyVolatilityPct: null, maxDrawdownPct: null, volumeZScore: null, volumeRatio3d: null, dailyReturns: [], daily };
  if (daily.length < 3) return out;
  const last = daily[daily.length - 1];
  const at = (daysAgo) => {
    const target = last.ts - daysAgo * 86400000;
    let best = null;
    for (const p of daily) if (Math.abs(p.ts - target) < Math.abs((best?.ts ?? Infinity) - target)) best = p;
    return best;
  };
  const p7 = at(7), p30 = daily[0];
  if (p7) out.change7d = (last.value / p7.value - 1) * 100;
  if (p30 && p30 !== last) out.change30d = (last.value / p30.value - 1) * 100;
  const rets = [];
  for (let i = 1; i < daily.length; i++) rets.push(Math.log(daily[i].value / daily[i - 1].value));
  out.dailyReturns = rets;
  out.dailyVolatilityPct = stdev(rets) * 100;
  let peak = -Infinity, maxDD = 0;
  for (const p of daily) { peak = Math.max(peak, p.value); maxDD = Math.min(maxDD, p.value / peak - 1); }
  out.maxDrawdownPct = maxDD * 100;
  if (dvol.length >= 8) {
    const vols = dvol.map((d) => d.value);
    const last3 = mean(vols.slice(-3));
    const m30 = mean(vols), s30 = stdev(vols);
    out.volumeZScore = s30 > 0 ? (last3 - m30) / s30 : null;
    out.volumeRatio3d = m30 > 0 ? last3 / m30 : null;
  }
  return out;
}

export function computeBeta(tokenStats, solStats) {
  // Align daily log returns by calendar day.
  const solByDay = new Map();
  const sd = solStats.daily || [];
  for (let i = 1; i < sd.length; i++) solByDay.set(sd[i].day, Math.log(sd[i].value / sd[i - 1].value));
  const xs = [], ys = [];
  const td = tokenStats.daily || [];
  for (let i = 1; i < td.length; i++) {
    const r = Math.log(td[i].value / td[i - 1].value);
    if (solByDay.has(td[i].day)) { ys.push(r); xs.push(solByDay.get(td[i].day)); }
  }
  if (xs.length < 8) return { beta: null, correlation: null, n: xs.length };
  const mx = mean(xs), my = mean(ys);
  let cov = 0, vx = 0, vy = 0;
  for (let i = 0; i < xs.length; i++) { cov += (xs[i] - mx) * (ys[i] - my); vx += (xs[i] - mx) ** 2; vy += (ys[i] - my) ** 2; }
  return { beta: vx > 0 ? cov / vx : null, correlation: vx > 0 && vy > 0 ? cov / Math.sqrt(vx * vy) : null, n: xs.length };
}

// ---------- risk flags ----------
export function buildRiskFlags(m) {
  const ocLabel = m.onchainSource || "GeckoTerminal";
  const flags = [];
  const add = (severity, title, evidence, source) => flags.push({ severity, title, evidence, source });
  const c = m.control || {}, l = m.liquidity || {}, s = m.stats || {}, t = m.token || {};
  if (c.mintAuthority === undefined) add("unknown", "Mint authority could not be verified", "RPC getAccountInfo did not return mint data.", "Solana RPC getAccountInfo");
  else if (c.mintAuthority) add("high", "Mint authority NOT renounced", `Mint authority is still held by ${shortAddr(c.mintAuthority)} — new supply can be created at any time.`, "Solana RPC getAccountInfo");
  else add("ok", "Mint authority renounced", "mintAuthority is null on-chain; supply cannot be inflated via mint.", "Solana RPC getAccountInfo");
  if (c.freezeAuthority === undefined) add("unknown", "Freeze authority could not be verified", "RPC getAccountInfo did not return mint data.", "Solana RPC getAccountInfo");
  else if (c.freezeAuthority) add("high", "Freeze authority present", `Freeze authority held by ${shortAddr(c.freezeAuthority)} — holder accounts can be frozen.`, "Solana RPC getAccountInfo");
  else add("ok", "No freeze authority", "freezeAuthority is null on-chain; accounts cannot be frozen by the issuer.", "Solana RPC getAccountInfo");
  if (l.totalReserveUsd != null) {
    if (l.totalReserveUsd < 50000) add("high", "Very low liquidity", `Total pool reserves are ${fmtUsd(l.totalReserveUsd)} (< $50k) — modest sell orders can move price sharply.`, `${ocLabel} pools`);
    else if (l.totalReserveUsd < 250000) add("medium", "Thin liquidity", `Total pool reserves are ${fmtUsd(l.totalReserveUsd)} (< $250k).`, `${ocLabel} pools`);
    else add("ok", "Liquidity depth adequate", `Total pool reserves are ${fmtUsd(l.totalReserveUsd)} across ${l.poolCount} pools.`, `${ocLabel} pools`);
  }
  if (l.topPoolSharePct != null) {
    if (l.topPoolSharePct > 95) add("high", "Liquidity concentrated in one pool", `Top pool holds ${l.topPoolSharePct.toFixed(1)}% of reserves.`, `${ocLabel} pools`);
    else if (l.topPoolSharePct > 80) add("medium", "Liquidity fairly concentrated", `Top pool holds ${l.topPoolSharePct.toFixed(1)}% of reserves.`, `${ocLabel} pools`);
    else add("ok", "Liquidity spread across pools", `Top pool holds ${l.topPoolSharePct.toFixed(1)}% of reserves across ${l.poolCount} pools.`, `${ocLabel} pools`);
  }
  if (c.top10SharePct != null) {
    if (c.top10SharePct > 50) add("high", "Top-10 holder concentration > 50%", `Top 10 holders hold ${c.top10SharePct.toFixed(1)}% of supply.`, c.top10Source || "Solana RPC getTokenLargestAccounts");
    else if (c.top10SharePct > 30) add("medium", "Top-10 holder concentration elevated", `Top 10 holders hold ${c.top10SharePct.toFixed(1)}% of supply.`, c.top10Source || "Solana RPC getTokenLargestAccounts");
    else add("ok", "Holder concentration moderate", `Top 10 holders hold ${c.top10SharePct.toFixed(1)}% of supply.`, c.top10Source || "Solana RPC getTokenLargestAccounts");
  } else {
    add("unknown", "Holder concentration unavailable", "getTokenLargestAccounts failed on all configured RPC endpoints in this run (the method is heavily throttled on Solana's official public endpoint and blocked on some keyless tiers). Concentration is NOT assumed safe. Add a CoinGecko API key (uses /onchain top_holders) or a dedicated RPC to verify.", "Solana RPC getTokenLargestAccounts");
  }
  if (s.dailyVolatilityPct != null) {
    if (s.dailyVolatilityPct > 12) add("high", "Extreme volatility", `30d daily volatility is ${s.dailyVolatilityPct.toFixed(1)}% (stdev of daily log returns).`, "CoinGecko market_chart");
    else if (s.dailyVolatilityPct > 8) add("medium", "High volatility", `30d daily volatility is ${s.dailyVolatilityPct.toFixed(1)}%.`, "CoinGecko market_chart");
    else add("ok", "Volatility within normal range for the class", `30d daily volatility is ${s.dailyVolatilityPct.toFixed(1)}%.`, "CoinGecko market_chart");
  }
  if (s.maxDrawdownPct != null && s.maxDrawdownPct < -50) add("medium", "Severe 30d drawdown", `Max drawdown over 30d is ${s.maxDrawdownPct.toFixed(1)}%.`, "CoinGecko market_chart");
  if (t.fdvUsd && t.marketCapUsd) {
    const r = t.fdvUsd / t.marketCapUsd;
    if (r > 5) add("high", "FDV far above market cap", `FDV/market cap = ${r.toFixed(2)}× — large future unlock dilution overhang.`, "CoinGecko coin detail");
    else if (r > 3) add("medium", "FDV well above market cap", `FDV/market cap = ${r.toFixed(2)}×.`, "CoinGecko coin detail");
    else add("ok", "FDV close to market cap", `FDV/market cap = ${r.toFixed(2)}×.`, "CoinGecko coin detail");
  }
  if (t.marketCapUsd != null && t.marketCapUsd < 1000000) add("medium", "Micro-cap token", `Market cap is ${fmtUsd(t.marketCapUsd)} (< $1M); manipulation and exit risk are structurally higher.`, "CoinGecko / onchain");
  if (l.oldestPoolAgeDays != null && l.oldestPoolAgeDays < 30) add("medium", "Young liquidity pools", `Oldest pool is ${l.oldestPoolAgeDays.toFixed(0)} days old (< 30d).`, `${ocLabel} pools`);
  if (!t.coingeckoId) add("medium", "No CoinGecko listing found", "Token resolves on-chain but has no CoinGecko coin id; market data coverage is limited to DEX data.", `${ocLabel} token info`);
  return flags;
}

export function riskRating(flags) {
  let score = 0;
  for (const f of flags) score += f.severity === "high" ? 2 : f.severity === "medium" ? 1 : f.severity === "unknown" ? 0.5 : 0;
  const rating = score <= 1 ? "Low" : score <= 3 ? "Moderate" : score <= 5.5 ? "Elevated" : "High";
  return { score, rating };
}

// ---------- attribution ----------
export function buildAttribution(m) {
  const s = m.stats || {}, sol = m.solStats || {}, peers = m.peers || [];
  const token7 = s.change7d, sol7 = sol.change7d;
  const peer7 = peers.map((p) => p.change7d).filter((v) => v != null && isFinite(v));
  const catMed = peer7.length ? median(peer7) : null;
  const { beta, correlation, n } = computeBeta(s, sol);
  const marketPart = beta != null && sol7 != null ? beta * sol7 : sol7;
  const alpha = token7 != null && marketPart != null ? token7 - marketPart : null;
  const lines = [];
  if (token7 != null && sol7 != null) {
    lines.push(`Token 7d return is ${fmtPct(token7)} vs SOL ${fmtPct(sol7)} over the same window.`);
    if (beta != null) lines.push(`Estimated 30d beta to SOL is ${beta.toFixed(2)} (correlation ${correlation?.toFixed(2)}, n=${n} daily returns), so the market-beta component explains about ${fmtPct(marketPart)} of the move.`);
    if (alpha != null) lines.push(`Residual (token-specific alpha) is ${fmtPct(alpha)} — ${Math.abs(alpha) < 3 ? "the move is mostly explained by the broader market" : alpha > 0 ? "the token outperformed what market beta alone predicts" : "the token underperformed what market beta alone predicts"}.`);
  }
  if (catMed != null && token7 != null) lines.push(`Category median 7d return is ${fmtPct(catMed)}; the token ${token7 >= catMed ? "beat" : "lagged"} its category by ${fmtPct(token7 - catMed)}.`);
  if (s.volumeZScore != null) lines.push(`Volume signal: last-3d average volume is ${s.volumeRatio3d?.toFixed(2)}× the 30d mean (z-score ${s.volumeZScore.toFixed(2)}) — ${s.volumeZScore > 1 ? "unusually heavy trading accompanied the move" : s.volumeZScore < -0.5 ? "the move happened on light volume, which weakens conviction" : "volume was broadly in line with the 30d baseline"}.`);
  const l = m.liquidity || {};
  if (l.volume24hUsd != null && l.totalReserveUsd) lines.push(`DEX turnover: 24h volume ${fmtUsd(l.volume24hUsd)} equals ${(l.volume24hUsd / l.totalReserveUsd).toFixed(2)}× total reserves — ${l.volume24hUsd / l.totalReserveUsd > 1 ? "very high churn relative to depth, consistent with speculative flow" : "turnover is moderate relative to depth"}.`);
  return { token7d: token7, sol7d: sol7, categoryMedian7d: catMed, beta, correlation, betaN: n, marketComponent: marketPart, alpha, lines };
}

// ---------- Q&A ----------
export function buildQA(m) {
  const t = m.token || {}, c = m.control || {}, l = m.liquidity || {}, s = m.stats || {}, a = m.attribution || {};
  const qa = [];
  qa.push({
    q: "Can the team mint more tokens?",
    a: c.mintAuthority === undefined ? "Unknown — mint data could not be read from RPC in this run; do not assume supply is fixed."
      : c.mintAuthority ? `Yes. The mint authority is still active (${shortAddr(c.mintAuthority)}), so supply can be increased at any time. Evidence: Solana RPC getAccountInfo on the mint account.`
      : "No. The mint authority is null on-chain (renounced), so new tokens cannot be minted. Evidence: Solana RPC getAccountInfo on the mint account.",
  });
  qa.push({
    q: "Can holder accounts be frozen?",
    a: c.freezeAuthority === undefined ? "Unknown — freeze authority could not be verified in this run."
      : c.freezeAuthority ? `Yes. A freeze authority exists (${shortAddr(c.freezeAuthority)}); the issuer can freeze token accounts. Evidence: Solana RPC getAccountInfo.`
      : "No. freezeAuthority is null on-chain. Evidence: Solana RPC getAccountInfo.",
  });
  qa.push({
    q: "Is liquidity concentrated or thin?",
    a: l.totalReserveUsd != null ? `Total reserves are ${fmtUsd(l.totalReserveUsd)} across ${l.poolCount} pools; the top pool holds ${l.topPoolSharePct?.toFixed(1)}% of reserves. ${l.totalReserveUsd < 50000 ? "That is below the $50k thin-liquidity threshold used in this memo." : l.topPoolSharePct > 80 ? "Liquidity is concentrated in a single venue." : "Depth and spread look acceptable by this memo's thresholds."} Evidence: ${m.onchainSource || "GeckoTerminal"} pools endpoint.`
      : "Liquidity data was unavailable in this run.",
  });
  qa.push({
    q: "How concentrated are the largest holders?",
    a: c.top10SharePct != null ? `The top 10 holders hold ${c.top10SharePct.toFixed(1)}% of total supply (${fmtNum(c.supplyUi, 0)} tokens). Note: holders include pool/treasury accounts, so this is an upper bound on whale concentration. Evidence: ${c.top10Source || "Solana RPC getTokenLargestAccounts"}.`
      : "Unavailable in this run: getTokenLargestAccounts failed on every configured RPC endpoint (the method is heavily throttled on Solana's official public endpoint and blocked on some keyless tiers). This memo does not assume concentration is low — re-run with a CoinGecko API key (uses /onchain top_holders) or a dedicated RPC (SOLANA_RPC_URL) to verify.",
  });
  qa.push({
    q: "Why did it move over the last 7 days?",
    a: a.lines?.length ? a.lines.join(" ") : "Insufficient price history to attribute the 7d move.",
  });
  qa.push({
    q: "What is the single biggest risk?",
    a: (() => {
      const bad = (m.flags || []).filter((f) => f.severity === "high" || f.severity === "medium");
      if (!bad.length) return "No high/medium flags triggered in this run; residual risk is mainly general market volatility. See Security flags for the full checklist.";
      const top = bad.find((f) => f.severity === "high") || bad[0];
      return `${top.title}. ${top.evidence} Overall risk rating: ${m.rating?.rating} (score ${m.rating?.score}).`;
    })(),
  });
  return qa;
}

// ---------- memo markdown ----------
export function buildMemoMarkdown(m) {
  const t = m.token || {}, s = m.stats || {}, l = m.liquidity || {}, c = m.control || {}, a = m.attribution || {};
  const L = [];
  L.push(`# Token Due Diligence Memo — ${t.name || "?"} (${t.symbol || "?"})`);
  L.push("");
  L.push(`- **Risk rating:** ${m.rating?.rating} (score ${m.rating?.score})`);
  L.push(`- **Generated:** ${m.generatedAt}`);
  L.push(`- **Solana mint:** \`${t.address || "n/a"}\``);
  L.push(`- **CoinGecko id:** ${t.coingeckoId || "none found"}`);
  L.push("");
  L.push("## Executive summary");
  L.push(m.summary || "");
  L.push("");
  L.push("## Token snapshot");
  L.push(`| Metric | Value |`);
  L.push(`|---|---|`);
  L.push(`| Price | ${fmtPrice(t.priceUsd)} |`);
  L.push(`| Market cap | ${fmtUsd(t.marketCapUsd)} |`);
  L.push(`| FDV | ${fmtUsd(t.fdvUsd)} |`);
  L.push(`| 24h volume (DEX) | ${fmtUsd(l.volume24hUsd)} |`);
  L.push(`| 7d change | ${fmtPct(s.change7d)} |`);
  L.push(`| 30d change | ${fmtPct(s.change30d)} |`);
  L.push(`| Daily volatility (30d) | ${s.dailyVolatilityPct != null ? s.dailyVolatilityPct.toFixed(1) + "%" : "n/a"} |`);
  L.push(`| Max drawdown (30d) | ${s.maxDrawdownPct != null ? s.maxDrawdownPct.toFixed(1) + "%" : "n/a"} |`);
  L.push(`| Circulating / total supply | ${t.circulatingSupply != null ? fmtNum(t.circulatingSupply, 0) : "n/a"} / ${c.supplyUi != null ? fmtNum(c.supplyUi, 0) : fmtNum(t.totalSupply, 0)} |`);
  L.push("");
  L.push("## Liquidity");
  L.push(`Total reserves ${fmtUsd(l.totalReserveUsd)} across ${l.poolCount ?? "n/a"} pools; top pool share ${l.topPoolSharePct != null ? l.topPoolSharePct.toFixed(1) + "%" : "n/a"}; 24h volume/reserves ${l.volumeToReserve != null ? l.volumeToReserve.toFixed(2) + "×" : "n/a"}.`);
  L.push("");
  L.push("| Pool | DEX | Reserves | 24h volume | 24h change |");
  L.push("|---|---|---|---|---|");
  for (const p of (l.pools || []).slice(0, 8)) L.push(`| ${p.name} | ${p.dex || "n/a"} | ${fmtUsd(p.reserveUsd)} | ${fmtUsd(p.volume24hUsd)} | ${fmtPct(p.change24hPct)} |`);
  L.push("");
  L.push("## Holders & control");
  L.push(`- Mint authority: ${c.mintAuthority === undefined ? "unverified" : c.mintAuthority ? "`" + c.mintAuthority + "` (active)" : "renounced (null)"}`);
  L.push(`- Freeze authority: ${c.freezeAuthority === undefined ? "unverified" : c.freezeAuthority ? "`" + c.freezeAuthority + "` (present)" : "none (null)"}`);
  L.push(`- Top-10 token account share: ${c.top10SharePct != null ? c.top10SharePct.toFixed(1) + "% of supply" : "unavailable (public RPC rate limit — see Risks & unknowns)"}`);
  L.push(`- On-chain supply: ${c.supplyUi != null ? fmtNum(c.supplyUi, 0) : "n/a"} (decimals ${c.decimals ?? "n/a"})`);
  L.push("");
  L.push("## Security flags");
  for (const f of m.flags || []) L.push(`- **[${f.severity.toUpperCase()}] ${f.title}** — ${f.evidence} _(source: ${f.source})_`);
  L.push("");
  L.push("## Market context & peers");
  L.push(`Primary category: ${m.category?.name || "n/a"}. SOL 7d: ${fmtPct(a.sol7d)}. Category median 7d: ${fmtPct(a.categoryMedian7d)}.`);
  L.push("");
  L.push("| Peer | Market cap | 7d change |");
  L.push("|---|---|---|");
  for (const p of m.peers || []) L.push(`| ${p.name} (${p.symbol}) | ${fmtUsd(p.marketCapUsd)} | ${fmtPct(p.change7d)} |`);
  L.push("");
  L.push("## Why it moved (7d)");
  for (const line of a.lines || []) L.push(`- ${line}`);
  L.push("");
  L.push("## Risks & unknowns");
  for (const u of m.unknowns || []) L.push(`- ${u}`);
  L.push("");
  L.push("## Sources");
  L.push("| Figure | Endpoint | Fetched at |");
  L.push("|---|---|---|");
  for (const src of m.sources || []) L.push(`| ${src.figure} | ${src.endpoint} | ${src.fetchedAt} |`);
  L.push("");
  L.push(`_Data powered by CoinGecko (https://www.coingecko.com/en/api). Onchain DEX data via ${m.onchainSource || "GeckoTerminal"} (CoinGecko's onchain data layer; GeckoTerminal is its public face). Solana control data via Solana JSON-RPC. This memo is automated research tooling, not financial advice._`);
  return L.join("\n");
}

// ---------- pipeline ----------
export async function runPipeline(input, opts = {}) {
  const {
    fetchJson,           // async (url, {headers, method, body, tag}) => {data, status}
    cg = cgConfig(),
    rpcs = DEFAULT_RPCS,
    onStep = () => {},
    cache = {},          // shared memo cache: {solChart, categories}
    now = () => new Date().toISOString(),
  } = opts;
  const steps = [];
  const sources = [];
  const unknowns = [];
  const step = async (id, label, endpoint, fn) => {
    const t0 = Date.now();
    const rec = { id, label, endpoint, status: "running", ms: null, summary: "", fetchedAt: now() };
    steps.push(rec); onStep({ ...rec });
    try {
      const summary = await fn(rec);
      rec.status = rec.status === "warn" ? "warn" : "ok";
      rec.summary = summary || "";
    } catch (e) {
      rec.status = "error";
      rec.summary = String(e.message || e).slice(0, 220);
    }
    rec.ms = Date.now() - t0;
    onStep({ ...rec });
    return rec;
  };
  const src = (figure, endpoint) => sources.push({ figure, endpoint, fetchedAt: now() });
  const m = { generatedAt: now(), input, token: {}, stats: {}, liquidity: {}, control: {}, peers: [], category: null, sources, unknowns };
  // Onchain data source: CoinGecko /onchain when a key is configured,
  // otherwise the public GeckoTerminal API (same data layer).
  const oc = cg.useOnchain
    ? { base: cg.base + "/onchain", headers: cg.headers, tag: "cg", label: "CoinGecko /onchain" }
    : { base: GT_BASE, headers: {}, tag: "gt", label: "GeckoTerminal" };
  m.onchainSource = oc.label;
  const ocGet = async (path, rec) => {
    try {
      const r = await fetchJson(oc.base + path, { headers: oc.headers, tag: oc.tag });
      return { ...r, endpoint: oc.base + path, label: oc.label };
    } catch (e) {
      if (!cg.useOnchain) throw e;
      // Degrade to the public GeckoTerminal endpoint, and say so.
      const r = await fetchJson(GT_BASE + path, { tag: "gt" });
      m.onchainSource = "GeckoTerminal (fallback; CoinGecko /onchain failed)";
      if (rec) rec.status = "warn";
      return { ...r, endpoint: GT_BASE + path, label: "GeckoTerminal (fallback)" };
    }
  };

  // 1. Resolve token
  let gtToken = null, cgId = null, address = null;
  const q = (input || "").trim();
  await step("resolve", "Resolve token", isSolanaAddress(q) ? `${oc.base}/networks/solana/tokens/{address}` : `${cg.base}/search?query=…`, async (rec) => {
    if (isSolanaAddress(q)) {
      address = q;
      const { data, endpoint, label } = await ocGet(`/networks/solana/tokens/${address}`, rec);
      gtToken = data.data.attributes;
      cgId = gtToken.coingecko_coin_id || null;
      src(`Token identity, FDV, reserves (${label})`, endpoint);
      return `${gtToken.name} (${gtToken.symbol})${cgId ? `, CoinGecko id "${cgId}"` : ", no CoinGecko id"} via ${label}`;
    }
    const { data } = await fetchJson(`${cg.base}/search?query=${encodeURIComponent(q)}`, { headers: cg.headers, tag: "cg" });
    src("Ticker → CoinGecko id", `${cg.base}/search?query=${encodeURIComponent(q)}`);
    const coin = (data.coins || [])[0];
    if (!coin) throw new Error(`No CoinGecko coin matched "${q}"`);
    cgId = coin.id;
    return `Matched ${coin.name} (${coin.symbol}) → id "${cgId}"`;
  });
  if (!cgId && !address) throw new Error("Could not resolve token input.");

  // CoinGecko coin detail (categories, market data, solana platform address)
  let cgCoin = null;
  if (cgId) {
    await step("cg-detail", "CoinGecko coin detail", `${cg.base}/coins/${cgId}`, async () => {
      const { data } = await fetchJson(`${cg.base}/coins/${cgId}?localization=false&tickers=false&community_data=false&developer_data=false`, { headers: cg.headers, tag: "cg" });
      cgCoin = data;
      src("Price, market cap, FDV, supply, categories", `${cg.base}/coins/${cgId}`);
      if (!address && data.platforms?.solana) address = data.platforms.solana;
      const md = data.market_data || {};
      return `${data.name} · mcap ${fmtUsd(md.market_cap?.usd)} · categories: ${(data.categories || []).slice(0, 3).join(", ") || "none"}`;
    });
  }
  // If resolved via ticker, fetch GT token info now that we may know the address
  if (!gtToken && address) {
    await step("gt-token", "Onchain token info", `${oc.base}/networks/solana/tokens/{address}`, async (rec) => {
      const { data, endpoint, label } = await ocGet(`/networks/solana/tokens/${address}`, rec);
      gtToken = data.data.attributes;
      src(`DEX price, FDV, reserves (${label})`, endpoint);
      return `${gtToken.name} · reserves ${fmtUsd(Number(gtToken.total_reserve_in_usd))} via ${label}`;
    });
  }
  if (!address) unknowns.push("No Solana mint address could be resolved for this coin; on-chain control checks were skipped.");

  // 2. Price history
  let chart = null;
  if (cgId) {
    await step("chart", "Price & volume history (30d)", `${cg.base}/coins/${cgId}/market_chart?days=30`, async () => {
      const { data } = await fetchJson(`${cg.base}/coins/${cgId}/market_chart?vs_currency=usd&days=30`, { headers: cg.headers, tag: "cg" });
      chart = data;
      src("30d price/volume series, volatility, drawdown", `${cg.base}/coins/${cgId}/market_chart?vs_currency=usd&days=30`);
      m.stats = computePriceStats(data.prices, data.total_volumes);
      return `7d ${fmtPct(m.stats.change7d)} · 30d ${fmtPct(m.stats.change30d)} · vol ${m.stats.dailyVolatilityPct?.toFixed(1)}%/day`;
    });
  }
  // SOL benchmark chart (shared cache)
  await step("sol-chart", "SOL benchmark (30d)", `${cg.base}/coins/solana/market_chart?days=30`, async () => {
    if (!cache.solChart) {
      const { data } = await fetchJson(`${cg.base}/coins/solana/market_chart?vs_currency=usd&days=30`, { headers: cg.headers, tag: "cg" });
      cache.solChart = data;
      src("SOL 30d benchmark series", `${cg.base}/coins/solana/market_chart?vs_currency=usd&days=30`);
    }
    m.solStats = computePriceStats(cache.solChart.prices, cache.solChart.total_volumes);
    return `SOL 7d ${fmtPct(m.solStats.change7d)}`;
  });

  // 3. Liquidity
  if (address) {
    await step("pools", "DEX liquidity pools", `${oc.base}/networks/solana/tokens/{address}/pools`, async (rec) => {
      const { data, endpoint, label } = await ocGet(`/networks/solana/tokens/${address}/pools?page=1`, rec);
      src(`Pool reserves, DEX volume, pool age (${label})`, endpoint);
      const pools = (data.data || []).map((p) => ({
        name: p.attributes.name, address: p.attributes.address, dex: p.relationships?.dex?.data?.id || null,
        reserveUsd: Number(p.attributes.reserve_in_usd) || 0,
        volume24hUsd: Number(p.attributes.volume_usd?.h24) || 0,
        change24hPct: Number(p.attributes.price_change_percentage?.h24),
        createdAt: p.attributes.pool_created_at || null,
      })).sort((a, b) => b.reserveUsd - a.reserveUsd);
      const totalReserve = pools.reduce((s, p) => s + p.reserveUsd, 0);
      const volume24h = pools.reduce((s, p) => s + p.volume24hUsd, 0);
      const oldest = pools.map((p) => p.createdAt).filter(Boolean).sort()[0];
      m.liquidity = {
        pools, poolCount: pools.length, totalReserveUsd: totalReserve, volume24hUsd: volume24h,
        topPoolSharePct: totalReserve > 0 && pools.length ? (pools[0].reserveUsd / totalReserve) * 100 : null,
        volumeToReserve: totalReserve > 0 ? volume24h / totalReserve : null,
        oldestPoolAgeDays: oldest ? (Date.now() - new Date(oldest).getTime()) / 86400000 : null,
      };
      return `${pools.length} pools · reserves ${fmtUsd(totalReserve)} · top pool ${m.liquidity.topPoolSharePct?.toFixed(1)}%`;
    });
  }

  // 4. Holders & control via Solana RPC
  if (address) {
    const rpcCall = async (method, params) => {
      let lastErr = null;
      const tried = [];
      for (const rpc of orderRpcsForMethod(method, rpcs)) {
        tried.push(new URL(rpc).host);
        try {
          const { data } = await fetchJson(rpc, { method: "POST", body: { jsonrpc: "2.0", id: 1, method, params }, tag: "rpc" });
          if (data.error) throw new Error(`${method} @ ${new URL(rpc).host}: ${data.error.message || JSON.stringify(data.error).slice(0, 120)}`);
          return { result: data.result, rpc };
        } catch (e) { lastErr = e; }
      }
      const err = lastErr || new Error(`${method} failed on all RPC endpoints`);
      err.triedHosts = tried;
      throw err;
    };
    await step("mint", "Mint / freeze authority (RPC)", "Solana RPC getAccountInfo", async () => {
      const { result, rpc } = await rpcCall("getAccountInfo", [address, { encoding: "jsonParsed" }]);
      src("Mint/freeze authority, on-chain supply", `Solana RPC getAccountInfo (${new URL(rpc).host})`);
      const info = result?.value?.data?.parsed?.info;
      if (!info) throw new Error("Mint account not found or not parseable (non-standard mint?)");
      m.control.mintAuthority = info.mintAuthority ?? null;
      m.control.freezeAuthority = info.freezeAuthority ?? null;
      m.control.decimals = info.decimals;
      m.control.supplyUi = Number(info.supply) / 10 ** info.decimals;
      return `mintAuthority ${m.control.mintAuthority ? "ACTIVE" : "renounced"} · freezeAuthority ${m.control.freezeAuthority ? "present" : "none"} · supply ${fmtNum(m.control.supplyUi, 0)}`;
    });
    await step("largest", "Top holder concentration", cg.useOnchain ? `${cg.base}/onchain/networks/solana/tokens/{mint}/top_holders` : "Solana RPC getTokenLargestAccounts", async (rec) => {
      // With a CoinGecko key, /onchain top_holders is the reliable source
      // (getTokenLargestAccounts is 429-throttled on Solana's official
      // public endpoint and blocked on several keyless tiers). Keyless
      // runs use the RPC chain; failure degrades to unknown, never safe.
      if (cg.useOnchain) {
        try {
          const url = `${cg.base}/onchain/networks/solana/tokens/${address}/top_holders`;
          const { data } = await fetchJson(url, { headers: cg.headers, tag: "cg" });
          const holders = data?.data?.attributes?.holders || [];
          if (!holders.length) throw new Error("top_holders returned no holders");
          const top10 = holders.slice(0, 10);
          m.control.top10SharePct = top10.reduce((s, h) => s + (Number(h.percentage) || 0), 0);
          m.control.topAccounts = top10.map((h) => ({ address: h.address, percentage: Number(h.percentage) || null }));
          m.control.top10Source = "CoinGecko /onchain top_holders";
          src("Top-10 holder concentration", url);
          return `Top 10 holders hold ${m.control.top10SharePct.toFixed(1)}% of supply`;
        } catch (e) { /* fall through to RPC chain */ }
      }
      try {
        const { result, rpc } = await rpcCall("getTokenLargestAccounts", [address]);
        m.control.top10Source = `Solana RPC getTokenLargestAccounts (${new URL(rpc).host})`;
        src("Top-10 holder concentration", m.control.top10Source);
        const top10 = (result.value || []).slice(0, 10);
        const sum = top10.reduce((s, a) => s + (a.uiAmount || 0), 0);
        m.control.top10SharePct = m.control.supplyUi ? (sum / m.control.supplyUi) * 100 : null;
        m.control.topAccounts = top10.map((a) => ({ address: a.address, uiAmount: a.uiAmount }));
        return `Top 10 accounts hold ${m.control.top10SharePct?.toFixed(1)}% of supply`;
      } catch (e) {
        rec.status = "warn";
        m.control.top10SharePct = null;
        unknowns.push(`Holder concentration unavailable: getTokenLargestAccounts failed on all configured RPC endpoints (tried: ${(e.triedHosts || []).join(", ") || "none"}; last error: ${String(e.message).slice(0, 140)}). The method is heavily throttled on Solana's official public endpoint and blocked on some keyless tiers; add a CoinGecko API key above (uses /onchain top_holders) or set SOLANA_RPC_URL to a dedicated endpoint to verify. Concentration is not assumed low.`);
        return "Unavailable (RPC rate limit) — memo flags this as unknown, not safe";
      }
    });
  }

  // 5. Peers by category
  if (cgCoin?.categories?.length) {
    await step("peers", "Category peers", `${cg.base}/coins/markets?category=…`, async (rec) => {
      if (!cache.categories) {
        const { data } = await fetchJson(`${cg.base}/coins/categories/list`, { headers: cg.headers, tag: "cg" });
        cache.categories = data;
      }
      const byName = new Map(cache.categories.map((c) => [c.name.toLowerCase(), c.category_id]));
      const cats = cgCoin.categories.filter(Boolean);
      const primaryName = cats.find((n) => !/ecosystem/i.test(n)) || cats[0];
      const catId = byName.get(primaryName.toLowerCase());
      if (!catId) { rec.status = "warn"; return `Category "${primaryName}" has no markets slug; peers skipped`; }
      m.category = { name: primaryName, id: catId, all: cats };
      const url = `${cg.base}/coins/markets?vs_currency=usd&category=${catId}&order=market_cap_desc&per_page=8&page=1&price_change_percentage=7d`;
      const { data } = await fetchJson(url, { headers: cg.headers, tag: "cg" });
      src("Category peer market caps & 7d changes", url);
      m.peers = (data || []).filter((p) => p.id !== cgId).slice(0, 5).map((p) => ({
        id: p.id, name: p.name, symbol: (p.symbol || "").toUpperCase(),
        marketCapUsd: p.market_cap, priceUsd: p.current_price,
        change7d: p.price_change_percentage_7d_in_currency ?? null,
      }));
      return `${primaryName}: ${m.peers.length} peers loaded`;
    });
  } else if (cgId) {
    unknowns.push("CoinGecko lists no categories for this token; peer comparison skipped.");
  }

  // Assemble token block
  const md = cgCoin?.market_data || {};
  m.token = {
    name: cgCoin?.name || gtToken?.name || q,
    symbol: (cgCoin?.symbol || gtToken?.symbol || "").toUpperCase(),
    address, coingeckoId: cgId,
    image: cgCoin?.image?.small || gtToken?.image_url || null,
    priceUsd: md.current_price?.usd ?? (gtToken ? Number(gtToken.price_usd) : null),
    marketCapUsd: md.market_cap?.usd ?? (gtToken?.market_cap_usd ? Number(gtToken.market_cap_usd) : null),
    fdvUsd: md.fully_diluted_valuation?.usd ?? (gtToken ? Number(gtToken.fdv_usd) : null),
    circulatingSupply: md.circulating_supply ?? null,
    totalSupply: md.total_supply ?? (gtToken ? Number(gtToken.normalized_total_supply) : null),
    athUsd: md.ath?.usd ?? null,
    categories: cgCoin?.categories || [],
  };
  if (chart) {
    const down = (arr, n = 140) => {
      if (!arr?.length) return [];
      const stepN = Math.max(1, Math.floor(arr.length / n));
      return arr.filter((_, i) => i % stepN === 0 || i === arr.length - 1);
    };
    m.priceSeries = down(chart.prices);
    m.volumeSeries = down(chart.total_volumes);
  }
  if (m.stats.dailyVolatilityPct == null && cgId) unknowns.push("30d price history was insufficient for volatility/drawdown statistics.");
  if (m.liquidity.totalReserveUsd == null) unknowns.push("DEX liquidity data unavailable in this run (onchain pools call failed or no Solana address).");
  unknowns.push("This memo covers market, liquidity and on-chain control data only. It does not audit contract code, verify team identity, check social/account authenticity, or detect wash trading; pool reserves can be withdrawn by LPs unless locked/burned, which this tool does not verify.");
  unknowns.push("Holder concentration (when available) counts token accounts, including DEX pool and treasury accounts, so it overstates individual-whale concentration.");

  m.attribution = buildAttribution(m);
  m.flags = buildRiskFlags(m);
  m.rating = riskRating(m.flags);
  const highs = m.flags.filter((f) => f.severity === "high");
  m.summary = `${m.token.name} (${m.token.symbol}) — risk rating ${m.rating.rating} (score ${m.rating.score}). ` +
    `Price ${fmtPrice(m.token.priceUsd)}, market cap ${fmtUsd(m.token.marketCapUsd)}, 7d ${fmtPct(m.stats.change7d)} vs SOL ${fmtPct(m.attribution.sol7d)}. ` +
    `DEX reserves ${fmtUsd(m.liquidity.totalReserveUsd)} across ${m.liquidity.poolCount ?? "n/a"} pools. ` +
    (highs.length ? `High-severity flags: ${highs.map((f) => f.title.toLowerCase()).join("; ")}. ` : "No high-severity flags triggered. ") +
    `Mint authority ${m.control.mintAuthority === undefined ? "unverified" : m.control.mintAuthority ? "still active" : "renounced"}; freeze authority ${m.control.freezeAuthority === undefined ? "unverified" : m.control.freezeAuthority ? "present" : "absent"}.`;
  m.qa = buildQA(m);
  m.steps = steps;
  m.markdown = buildMemoMarkdown(m);
  return m;
}
