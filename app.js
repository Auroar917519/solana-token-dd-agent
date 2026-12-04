import { runPipeline, cgConfig, fmtUsd, fmtNum, fmtPct, fmtPrice, shortAddr, DEFAULT_RPCS } from "./dd-core.js?v=5";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const pctClass = (v) => (v == null ? "" : v >= 0 ? "pos" : "neg");

let currentMemo = null;
let snapshot = null;
const liveCache = {};

// ---------- browser fetch with pacing + 429 backoff ----------
const lastCall = { cg: 0, gt: 0, rpc: 0 };
const MIN_GAP = { cg: 1500, gt: 600, rpc: 300 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function fetchJson(url, { headers = {}, method = "GET", body, tag = "cg" } = {}) {
  let attempt = 0;
  while (true) {
    const wait = MIN_GAP[tag] - (Date.now() - lastCall[tag]);
    if (wait > 0) await sleep(wait);
    lastCall[tag] = Date.now();
    let res;
    try {
      res = await fetch(url, { method, headers: { accept: "application/json", ...(body ? { "content-type": "application/json" } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    } catch (e) {
      if (++attempt > 2) throw new Error(`Network/CORS error reaching ${new URL(url).host}: ${e.message}`);
      await sleep(1500 * attempt); continue;
    }
    if (res.status === 429) {
      if (tag === "rpc") { // fail fast: pipeline tries the next RPC endpoint, then degrades
        if (++attempt > 1) throw new Error(`HTTP 429 rate-limited by ${new URL(url).host}`);
        await sleep(3000); continue;
      }
      if (++attempt > 3) throw new Error(`HTTP 429 rate-limited by ${new URL(url).host} (keyless public API). Add a free CoinGecko demo key above, or use the snapshot examples.`);
      await sleep(8000 * attempt); continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
    return { data: await res.json(), status: res.status };
  }
}

// ---------- SVG charts ----------
function priceChart(series) {
  if (!series?.length) return "<p class='loading'>No price series available.</p>";
  const W = 720, H = 190, P = 8;
  const vals = series.map((p) => p[1]);
  const min = Math.min(...vals), max = Math.max(...vals);
  const x = (i) => P + (i / (series.length - 1)) * (W - 2 * P);
  const y = (v) => H - P - ((v - min) / (max - min || 1)) * (H - 2 * P - 14);
  const line = series.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p[1]).toFixed(1)}`).join(" ");
  const area = `${line} L${x(series.length - 1)},${H - P} L${x(0)},${H - P} Z`;
  const up = vals[vals.length - 1] >= vals[0];
  const col = up ? "#2dd4bf" : "#f87171";
  const d0 = new Date(series[0][0]).toISOString().slice(0, 10), d1 = new Date(series[series.length - 1][0]).toISOString().slice(0, 10);
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="30 day price chart">
    <path d="${area}" fill="${col}" opacity="0.12"/><path d="${line}" fill="none" stroke="${col}" stroke-width="2"/>
    <text x="${P}" y="12" fill="#93a5bc" font-size="11" font-family="monospace">high ${fmtPrice(max)}</text>
    <text x="${W - P}" y="12" fill="#93a5bc" font-size="11" font-family="monospace" text-anchor="end">low ${fmtPrice(min)}</text>
    <text x="${P}" y="${H - 1}" fill="#6b7f98" font-size="10" font-family="monospace">${d0}</text>
    <text x="${W - P}" y="${H - 1}" fill="#6b7f98" font-size="10" font-family="monospace" text-anchor="end">${d1}</text></svg>`;
}
function liquidityBars(pools) {
  if (!pools?.length) return "<p class='loading'>No pool data.</p>";
  const max = Math.max(...pools.map((p) => p.reserveUsd), 1);
  return pools.slice(0, 6).map((p, i) => `
    <div class="bar-row"><span title="${esc(p.address)}">${esc(p.name)} <span style="color:var(--faint)">${esc(p.dex || "")}</span></span>
    <div class="bar-track"><div class="bar-fill${i ? " violet" : ""}" style="width:${Math.max(1.5, (p.reserveUsd / max) * 100)}%"></div></div>
    <span class="bn">${fmtUsd(p.reserveUsd)}</span></div>`).join("");
}

// ---------- rendering ----------
function renderSteps(steps) {
  $("steps").innerHTML = steps.map((s) => `
    <li class="step ${s.status}">
      <div class="s-head"><span class="s-label"><span class="dot ${s.status}"></span>${esc(s.label)}</span><span class="s-ms">${s.ms != null ? s.ms + " ms" : "…"}</span></div>
      <div class="s-endpoint">${esc(s.endpoint)}</div>
      ${s.summary ? `<div class="s-summary">${esc(s.summary)}</div>` : ""}
    </li>`).join("");
}
function stat(k, v, cls = "") { return `<div class="stat"><div class="k">${k}</div><div class="v ${cls}">${v}</div></div>`; }
// Compact USD for stat cards so billion-scale figures never overflow.
const fmtUsdC = (v) => {
  if (v == null || !isFinite(v)) return "n/a";
  const a = Math.abs(v);
  if (a >= 1e9) return "$" + (v / 1e9).toFixed(2) + "B";
  if (a >= 1e6) return "$" + (v / 1e6).toFixed(2) + "M";
  if (a >= 1e3) return "$" + (v / 1e3).toFixed(1) + "k";
  return fmtUsd(v);
};

function renderMemo(m) {
  currentMemo = m;
  const t = m.token, s = m.stats || {}, l = m.liquidity || {}, c = m.control || {}, a = m.attribution || {};
  const circRatio = t.circulatingSupply && c.supplyUi ? (t.circulatingSupply / c.supplyUi) * 100 : null;
  $("memo-body").innerHTML = `
  <div class="memo-head">
    <div>
      <h2>${esc(t.name)} <span style="color:var(--muted)">(${esc(t.symbol)})</span> — Due Diligence Memo</h2>
      <div class="sub">mint ${esc(t.address || "n/a")}<br>coingecko id ${esc(t.coingeckoId || "none")} · generated ${esc(m.generatedAt)}</div>
    </div>
    <div class="rating"><span class="badge ${esc(m.rating.rating)}">${esc(m.rating.rating)} risk</span><div class="score">flag score ${m.rating.score}</div></div>
  </div>

  <h3 class="sec">Executive summary</h3>
  <p class="summary">${esc(m.summary)}</p>

  <h3 class="sec">Token snapshot</h3>
  <div class="grid">
    ${stat("Price", fmtPrice(t.priceUsd))}
    ${stat("Market cap", fmtUsdC(t.marketCapUsd))}
    ${stat("FDV", fmtUsdC(t.fdvUsd))}
    ${stat("FDV / mcap", t.fdvUsd && t.marketCapUsd ? (t.fdvUsd / t.marketCapUsd).toFixed(2) + "×" : "n/a")}
    ${stat("7d change", fmtPct(s.change7d), pctClass(s.change7d))}
    ${stat("30d change", fmtPct(s.change30d), pctClass(s.change30d))}
    ${stat("Daily volatility", s.dailyVolatilityPct != null ? s.dailyVolatilityPct.toFixed(1) + "%" : "n/a")}
    ${stat("Max drawdown 30d", s.maxDrawdownPct != null ? s.maxDrawdownPct.toFixed(1) + "%" : "n/a", "neg")}
    ${stat("Volume z-score", s.volumeZScore != null ? s.volumeZScore.toFixed(2) : "n/a")}
    ${stat("Circulating share", circRatio != null ? circRatio.toFixed(1) + "%" : "n/a")}
  </div>
  <div class="chart-wrap"><p class="cap">Price, last 30 days (CoinGecko market_chart)</p>${priceChart(m.priceSeries)}</div>

  <h3 class="sec">Liquidity</h3>
  <div class="grid">
    ${stat("Total reserves", fmtUsdC(l.totalReserveUsd))}
    ${stat("Pools", l.poolCount ?? "n/a")}
    ${stat("Top pool share", l.topPoolSharePct != null ? l.topPoolSharePct.toFixed(1) + "%" : "n/a")}
    ${stat("24h DEX volume", fmtUsdC(l.volume24hUsd))}
    ${stat("Vol / reserves", l.volumeToReserve != null ? l.volumeToReserve.toFixed(2) + "×" : "n/a")}
    ${stat("Oldest pool age", l.oldestPoolAgeDays != null ? l.oldestPoolAgeDays.toFixed(0) + " d" : "n/a")}
  </div>
  ${liquidityBars(l.pools)}
  <table><thead><tr><th>Pool</th><th>DEX</th><th class="num">Reserves</th><th class="num">24h volume</th><th class="num">24h change</th></tr></thead>
  <tbody>${(l.pools || []).slice(0, 8).map((p) => `<tr><td>${esc(p.name)}</td><td>${esc(p.dex || "n/a")}</td><td class="num">${fmtUsd(p.reserveUsd)}</td><td class="num">${fmtUsd(p.volume24hUsd)}</td><td class="num ${pctClass(p.change24hPct)}">${fmtPct(p.change24hPct)}</td></tr>`).join("")}</tbody></table>

  <h3 class="sec">Holders &amp; control</h3>
  <table><tbody>
    <tr><td>Mint authority</td><td class="num">${c.mintAuthority === undefined ? "unverified" : c.mintAuthority ? esc(shortAddr(c.mintAuthority)) + " (ACTIVE)" : "renounced (null)"}</td></tr>
    <tr><td>Freeze authority</td><td class="num">${c.freezeAuthority === undefined ? "unverified" : c.freezeAuthority ? esc(shortAddr(c.freezeAuthority)) + " (present)" : "none (null)"}</td></tr>
    <tr><td>On-chain supply</td><td class="num">${c.supplyUi != null ? fmtNum(c.supplyUi, 0) : "n/a"} (decimals ${c.decimals ?? "n/a"})</td></tr>
    <tr><td>Top-10 account share</td><td class="num">${c.top10SharePct != null ? c.top10SharePct.toFixed(1) + "% of supply" : "unavailable — RPC rate limit (flagged below)"}</td></tr>
  </tbody></table>

  <h3 class="sec">Security flags</h3>
  ${(m.flags || []).map((f) => `<div class="flag"><span class="sev ${f.severity}">${f.severity.toUpperCase()}</span><div><strong>${esc(f.title)}</strong><br>${esc(f.evidence)} <span class="src">[${esc(f.source)}]</span></div></div>`).join("")}

  <h3 class="sec">Market context &amp; peers</h3>
  <p class="summary">Primary category: <strong>${esc(m.category?.name || "n/a")}</strong> · SOL 7d <span class="${pctClass(a.sol7d)}">${fmtPct(a.sol7d)}</span> · category median 7d <span class="${pctClass(a.categoryMedian7d)}">${fmtPct(a.categoryMedian7d)}</span></p>
  <table><thead><tr><th>Peer</th><th class="num">Market cap</th><th class="num">7d change</th></tr></thead>
  <tbody>${(m.peers || []).map((p) => `<tr><td>${esc(p.name)} (${esc(p.symbol)})</td><td class="num">${fmtUsd(p.marketCapUsd)}</td><td class="num ${pctClass(p.change7d)}">${fmtPct(p.change7d)}</td></tr>`).join("") || "<tr><td colspan='3'>No peer data in this run.</td></tr>"}</tbody></table>

  <h3 class="sec">Why it moved (7d)</h3>
  <div class="grid">
    ${stat("Token 7d", fmtPct(a.token7d), pctClass(a.token7d))}
    ${stat("SOL 7d", fmtPct(a.sol7d), pctClass(a.sol7d))}
    ${stat("Beta to SOL", a.beta != null ? a.beta.toFixed(2) : "n/a")}
    ${stat("Market component", fmtPct(a.marketComponent), pctClass(a.marketComponent))}
    ${stat("Alpha (residual)", fmtPct(a.alpha), pctClass(a.alpha))}
    ${stat("Category median 7d", fmtPct(a.categoryMedian7d), pctClass(a.categoryMedian7d))}
  </div>
  <ul class="tight">${(a.lines || []).map((x) => `<li>${esc(x)}</li>`).join("")}</ul>

  <h3 class="sec">Risks &amp; unknowns</h3>
  <ul class="tight unknowns">${(m.unknowns || []).map((x) => `<li>${esc(x)}</li>`).join("")}</ul>

  <h3 class="sec">Sources</h3>
  <table class="src-table"><thead><tr><th>Figure</th><th>Endpoint</th><th>Fetched at</th></tr></thead>
  <tbody>${(m.sources || []).map((x) => `<tr><td>${esc(x.figure)}</td><td class="ep">${esc(x.endpoint)}</td><td>${esc(x.fetchedAt)}</td></tr>`).join("")}</tbody></table>`;

  // Q&A
  $("qa-section").hidden = false;
  $("qa-answer").hidden = true;
  $("qa-buttons").innerHTML = (m.qa || []).map((x, i) => `<button data-qa="${i}">${esc(x.q)}</button>`).join("");
  $("qa-buttons").querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
    const item = m.qa[Number(b.dataset.qa)];
    $("qa-answer").hidden = false;
    $("qa-answer").innerHTML = `<strong>${esc(item.q)}</strong><br>${esc(item.a)}`;
  }));
}

// ---------- wiring ----------
function setActiveChip(sym) {
  document.querySelectorAll(".chip").forEach((c) => c.classList.toggle("active", c.dataset.sym === sym));
}
async function loadSnapshot() {
  try {
    const res = await fetch("data/snapshot.json");
    snapshot = await res.json();
    $("example-chips").innerHTML = snapshot.tokens.map((t) =>
      `<button class="chip" data-sym="${esc(t.token.symbol)}">${esc(t.token.symbol)}<span class="r">${esc(t.rating.rating)}</span></button>`).join("");
    document.querySelectorAll(".chip").forEach((c) => c.addEventListener("click", () => {
      const t = snapshot.tokens.find((x) => x.token.symbol === c.dataset.sym);
      if (!t) return;
      $("trace-mode").textContent = "snapshot " + (snapshot.generatedAt || "").slice(0, 10);
      renderSteps(t.steps || []);
      renderMemo(t);
      setActiveChip(t.token.symbol);
      $("token-input").value = t.token.address || t.token.symbol;
    }));
    const first = snapshot.tokens[0];
    if (first) {
      $("trace-mode").textContent = "snapshot " + (snapshot.generatedAt || "").slice(0, 10);
      renderSteps(first.steps || []);
      renderMemo(first);
      setActiveChip(first.token.symbol);
      $("token-input").value = first.token.address || first.token.symbol;
    }
  } catch (e) {
    $("memo-body").innerHTML = `<p class="loading">Snapshot failed to load (${esc(e.message)}). Run <code>node scripts/fetch-snapshot.mjs</code>, or use “Run live DD”.</p>`;
  }
}

$("run-btn").addEventListener("click", async () => {
  const input = $("token-input").value.trim();
  if (!input) { $("token-input").focus(); return; }
  const btn = $("run-btn");
  btn.disabled = true; btn.textContent = "Agent running…";
  $("memo-body").innerHTML = `<p class="loading"><strong>Agent running…</strong> watch the trace on the left — each step is a live tool call. The memo appears here when the pipeline finishes.</p>`;
  $("qa-section").hidden = true;
  $("trace-mode").textContent = "live";
  const liveSteps = [];
  const onStep = (s) => {
    const i = liveSteps.findIndex((x) => x.id === s.id);
    if (i >= 0) liveSteps[i] = s; else liveSteps.push(s);
    renderSteps(liveSteps);
  };
  try {
    const key = $("cg-key").value.trim();
    const cg = cgConfig({ apiKey: key, plan: key.startsWith("CG-") ? "pro" : "demo" });
    $("mode-note").textContent = "CoinGecko mode: " + cg.mode;
    const memo = await runPipeline(input, { fetchJson, cg, rpcs: DEFAULT_RPCS, cache: liveCache, onStep });
    renderMemo(memo);
    setActiveChip("");
  } catch (e) {
    $("memo-body").innerHTML = `<p class="loading"><strong>Live run failed:</strong> ${esc(e.message)}<br>The snapshot examples above remain fully usable. Keyless CoinGecko is rate-limited — adding a free demo key usually resolves 429s.</p>`;
  } finally {
    btn.disabled = false; btn.textContent = "Run live DD";
  }
});

$("download-btn").addEventListener("click", () => {
  if (!currentMemo) return;
  const blob = new Blob([currentMemo.markdown], { type: "text/markdown" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `dd-memo-${currentMemo.token.symbol.toLowerCase()}.md`;
  a.click();
  URL.revokeObjectURL(a.href);
});

$("mode-note").textContent = "CoinGecko mode: keyless (add a key to raise limits)";
loadSnapshot();
