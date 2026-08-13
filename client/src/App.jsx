import React, { useState, useEffect, useRef, useCallback } from "react";
import { Plus, X, Settings, ChevronDown, RefreshCw, TrendingUp, TrendingDown, Minus, Radio, Info } from "lucide-react";

/* ---------------------------------------------------------
   DESIGN TOKENS
--------------------------------------------------------- */
const C = {
  void: "#0A0D12",
  panel: "#12161D",
  panel2: "#161B24",
  line: "#232833",
  lineSoft: "#1A1F29",
  ink: "#E7E9EE",
  inkDim: "#7C8494",
  inkFaint: "#4B5261",
  buy: "#35C480",
  buyDim: "#1E4A38",
  sell: "#E5556B",
  sellDim: "#4A2530",
  hold: "#C9A227",
  holdDim: "#40371B",
  wire: "#5B84F0",
};

const FONT_IMPORT =
  "@import url('https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@500;600;700&family=IBM+Plex+Mono:wght@400;500;600&family=Inter:wght@400;500;600&display=swap');";

/* ---------------------------------------------------------
   PRNG + SIMULATED MARKET DATA
--------------------------------------------------------- */
function mulberry32(seed) {
  let a = seed;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hashSeed(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (Math.imul(31, h) + str.charCodeAt(i)) | 0;
  return h;
}

const BASE_PRICES = {
  SPY: 561, QQQ: 492, DIA: 412, IWM: 224,
  AAPL: 231, NVDA: 138, MSFT: 468, TSLA: 268,
  AMZN: 218, GOOGL: 196, META: 612, AMD: 152,
};
function basePrice(symbol) {
  return BASE_PRICES[symbol] || 50 + (hashSeed(symbol) % 400);
}

// Generates an initial rolling window of OHLCV candles for a symbol
function genInitialCandles(symbol, n = 60) {
  const rnd = mulberry32(hashSeed(symbol) || 1);
  let price = basePrice(symbol);
  const vol = 0.004 + (hashSeed(symbol + "v") % 100) / 20000; // per-candle volatility
  const candles = [];
  for (let i = 0; i < n; i++) {
    const drift = (rnd() - 0.5) * vol * price * 2;
    const open = price;
    const close = Math.max(1, price + drift);
    const high = Math.max(open, close) + rnd() * vol * price * 0.6;
    const low = Math.min(open, close) - rnd() * vol * price * 0.6;
    const baseVol = 1_000_000 + (hashSeed(symbol + i) % 3_000_000);
    const volume = Math.round(baseVol * (0.6 + rnd() * 0.9));
    candles.push({ t: i, open, high, low, close, volume });
    price = close;
  }
  return { candles, rndState: hashSeed(symbol) + n };
}

// Advances one new simulated candle from the last one
function nextCandle(symbol, candles, tick) {
  const rnd = mulberry32(hashSeed(symbol) + tick);
  const last = candles[candles.length - 1];
  const vol = 0.004 + (hashSeed(symbol + "v") % 100) / 20000;
  const drift = (rnd() - 0.5) * vol * last.close * 2;
  const open = last.close;
  const close = Math.max(1, open + drift);
  const high = Math.max(open, close) + rnd() * vol * open * 0.6;
  const low = Math.min(open, close) - rnd() * vol * open * 0.6;
  const baseVol = 1_000_000 + (hashSeed(symbol + tick) % 3_000_000);
  const volume = Math.round(baseVol * (0.6 + rnd() * 0.9));
  return { t: last.t + 1, open, high, low, close, volume };
}

/* ---------------------------------------------------------
   LIVE DATA (optional, if user supplies an API key)
   Two supported providers — Twelve Data (default) and Alpha Vantage.
--------------------------------------------------------- */
async function fetchLiveCandlesTD(symbol, apiKey) {
  const url = `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(
    symbol
  )}&interval=15min&outputsize=60&apikey=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url);
  const data = await res.json();
  if (!data.values || !Array.isArray(data.values)) {
    throw new Error(data?.message || "No data returned");
  }
  return data.values
    .slice()
    .reverse()
    .map((v, i) => ({
      t: i,
      date: v.datetime,
      open: parseFloat(v.open),
      high: parseFloat(v.high),
      low: parseFloat(v.low),
      close: parseFloat(v.close),
      volume: parseFloat(v.volume) || 0,
    }));
}

async function fetchHistoricalDailyTD(symbol, apiKey, outputsize = 260) {
  const url = `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(
    symbol
  )}&interval=1day&outputsize=${outputsize}&apikey=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url);
  const data = await res.json();
  if (!data.values || !Array.isArray(data.values)) {
    throw new Error(data?.message || "No historical data returned");
  }
  return data.values
    .slice()
    .reverse()
    .map((v, i) => ({
      t: i,
      date: v.datetime,
      open: parseFloat(v.open),
      high: parseFloat(v.high),
      low: parseFloat(v.low),
      close: parseFloat(v.close),
      volume: parseFloat(v.volume) || 0,
    }));
}

function avSeriesKey(data) {
  return Object.keys(data || {}).find((k) => k.toLowerCase().startsWith("time series"));
}
function avError(data) {
  return data?.["Note"] || data?.["Information"] || data?.["Error Message"] || "No data returned";
}

async function fetchLiveCandlesAV(symbol, apiKey) {
  const url = `https://www.alphavantage.co/query?function=TIME_SERIES_INTRADAY&symbol=${encodeURIComponent(
    symbol
  )}&interval=15min&outputsize=compact&apikey=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url);
  const data = await res.json();
  const key = avSeriesKey(data);
  if (!key) throw new Error(avError(data));
  const series = data[key];
  return Object.keys(series)
    .sort()
    .map((d, i) => {
      const v = series[d];
      return {
        t: i, date: d,
        open: parseFloat(v["1. open"]), high: parseFloat(v["2. high"]),
        low: parseFloat(v["3. low"]), close: parseFloat(v["4. close"]),
        volume: parseFloat(v["5. volume"]) || 0,
      };
    });
}

async function fetchHistoricalDailyAV(symbol, apiKey, outputsize = 260) {
  const url = `https://www.alphavantage.co/query?function=TIME_SERIES_DAILY&symbol=${encodeURIComponent(
    symbol
  )}&outputsize=full&apikey=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url);
  const data = await res.json();
  const key = "Time Series (Daily)";
  if (!data[key]) throw new Error(avError(data));
  const series = data[key];
  return Object.keys(series)
    .sort()
    .slice(-outputsize)
    .map((d, i) => {
      const v = series[d];
      return {
        t: i, date: d,
        open: parseFloat(v["1. open"]), high: parseFloat(v["2. high"]),
        low: parseFloat(v["3. low"]), close: parseFloat(v["4. close"]),
        volume: parseFloat(v["5. volume"]) || 0,
      };
    });
}

async function fetchLiveCandles(symbol, apiKey, provider) {
  return provider === "alphavantage" ? fetchLiveCandlesAV(symbol, apiKey) : fetchLiveCandlesTD(symbol, apiKey);
}
async function fetchHistoricalDaily(symbol, apiKey, provider, outputsize = 260) {
  return provider === "alphavantage"
    ? fetchHistoricalDailyAV(symbol, apiKey, outputsize)
    : fetchHistoricalDailyTD(symbol, apiKey, outputsize);
}


// Simulated 12-month daily series for demo-mode backtesting (clearly labeled, never presented as real)
function genSimulatedYear(symbol, days = 260) {
  const { candles } = genInitialCandles(symbol, days);
  const start = new Date();
  start.setDate(start.getDate() - days * 1.45); // approx trading-day spacing
  return candles.map((c, i) => {
    const d = new Date(start);
    d.setDate(d.getDate() + Math.round(i * 1.45));
    return { ...c, date: d.toISOString().slice(0, 10) };
  });
}

/* ---------------------------------------------------------
   MACRO OVERLAY — earnings calendar + news sentiment (Finnhub)
--------------------------------------------------------- */
async function fetchEarningsDates(symbol, finnhubKey, fromDate, toDate) {
  const url = `https://finnhub.io/api/v1/calendar/earnings?from=${fromDate}&to=${toDate}&symbol=${encodeURIComponent(
    symbol
  )}&token=${encodeURIComponent(finnhubKey)}`;
  const res = await fetch(url);
  const data = await res.json();
  if (!data.earningsCalendar) throw new Error("No earnings calendar returned");
  return data.earningsCalendar.map((e) => e.date);
}

async function fetchCompanyNews(symbol, finnhubKey, days = 4) {
  const to = new Date();
  const from = new Date();
  from.setDate(from.getDate() - days);
  const fmt = (d) => d.toISOString().slice(0, 10);
  const url = `https://finnhub.io/api/v1/company-news?symbol=${encodeURIComponent(
    symbol
  )}&from=${fmt(from)}&to=${fmt(to)}&token=${encodeURIComponent(finnhubKey)}`;
  const res = await fetch(url);
  const data = await res.json();
  if (!Array.isArray(data)) throw new Error("No news returned");
  return data.slice(0, 10).map((n) => n.headline).filter(Boolean);
}

// Uses the in-browser Claude API call to read headlines and produce a short macro/sentiment read.
// This never touches the quantitative score directly — it's shown as a separate, transparent overlay.
async function getMacroRead(symbol, headlines) {
  if (!headlines || headlines.length === 0) {
    return { sentiment: 0, summary: "No recent headlines found." };
  }
  const prompt = `You are a neutral markets analyst. Here are recent headlines mentioning ${symbol}:
${headlines.map((h, i) => `${i + 1}. ${h}`).join("\n")}

Respond with ONLY JSON, no markdown fences, no preamble:
{"sentiment": <number from -1 (bearish/risk-off) to 1 (bullish/risk-on)>, "summary": "<one plain sentence on what's driving sentiment, under 25 words>"}`;

  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "claude-sonnet-4-6",
      max_tokens: 200,
      messages: [{ role: "user", content: prompt }],
    }),
  });
  const data = await response.json();
  const text = (data.content || []).map((b) => b.text || "").join("").trim();
  const clean = text.replace(/```json|```/g, "").trim();
  try {
    const parsed = JSON.parse(clean);
    return { sentiment: clamp(Number(parsed.sentiment) || 0, -1, 1), summary: parsed.summary || "" };
  } catch {
    return { sentiment: 0, summary: "Couldn't parse a macro read this time." };
  }
}

/* ---------------------------------------------------------
   INDICATORS
--------------------------------------------------------- */
function sma(arr, period) {
  const out = [];
  for (let i = 0; i < arr.length; i++) {
    if (i < period - 1) { out.push(null); continue; }
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) sum += arr[j];
    out.push(sum / period);
  }
  return out;
}
function ema(arr, period) {
  const out = [];
  const k = 2 / (period + 1);
  let prev = null;
  for (let i = 0; i < arr.length; i++) {
    if (arr[i] == null) { out.push(null); continue; }
    if (prev == null) {
      // seed with SMA of first `period` values once available
      if (i >= period - 1) {
        let sum = 0;
        for (let j = i - period + 1; j <= i; j++) sum += arr[j];
        prev = sum / period;
        out.push(prev);
      } else out.push(null);
    } else {
      prev = arr[i] * k + prev * (1 - k);
      out.push(prev);
    }
  }
  return out;
}
function rsi(closes, period = 14) {
  const out = new Array(closes.length).fill(null);
  if (closes.length < period + 1) return out;
  let gains = 0, losses = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) gains += d; else losses -= d;
  }
  let avgGain = gains / period, avgLoss = losses / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    const g = d > 0 ? d : 0, l = d < 0 ? -d : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}
function macd(closes, fast = 12, slow = 26, signalP = 9) {
  const emaFast = ema(closes, fast);
  const emaSlow = ema(closes, slow);
  const macdLine = closes.map((_, i) =>
    emaFast[i] != null && emaSlow[i] != null ? emaFast[i] - emaSlow[i] : null
  );
  const cleanForSignal = macdLine.map((v) => (v == null ? 0 : v));
  const signal = ema(cleanForSignal, signalP).map((v, i) => (macdLine[i] == null ? null : v));
  const hist = macdLine.map((v, i) => (v != null && signal[i] != null ? v - signal[i] : null));
  return { macdLine, signal, hist };
}
function bollinger(closes, period = 20, mult = 2) {
  const mid = sma(closes, period);
  const upper = [], lower = [];
  for (let i = 0; i < closes.length; i++) {
    if (mid[i] == null) { upper.push(null); lower.push(null); continue; }
    let sumSq = 0;
    for (let j = i - period + 1; j <= i; j++) sumSq += (closes[j] - mid[i]) ** 2;
    const sd = Math.sqrt(sumSq / period);
    upper.push(mid[i] + mult * sd);
    lower.push(mid[i] - mult * sd);
  }
  return { mid, upper, lower };
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/* ---------------------------------------------------------
   CONFLUENCE SCORING
--------------------------------------------------------- */
const WEIGHTS = { rsi: 0.20, macd: 0.25, ma: 0.25, bb: 0.20, vol: 0.10 };

function computeSignal(candles) {
  const closes = candles.map((c) => c.close);
  const volumes = candles.map((c) => c.volume);
  const n = closes.length;
  if (n < 30) return null;

  const rsiArr = rsi(closes, 14);
  const { hist } = macd(closes, 12, 26, 9);
  const ema9 = ema(closes, 9);
  const ema21 = ema(closes, 21);
  const bb = bollinger(closes, 20, 2);
  const volSma = sma(volumes, 20);

  const i = n - 1;
  const price = closes[i];

  const rsiVal = rsiArr[i];
  const rsiVote = rsiVal == null ? 0 : clamp((50 - rsiVal) / 50, -1, 1);

  const histVal = hist[i];
  const macdVote = histVal == null ? 0 : clamp((histVal / price) * 400, -1, 1);

  const maGap = ema9[i] != null && ema21[i] != null ? (ema9[i] - ema21[i]) / price : 0;
  const maVote = clamp(maGap * 60, -1, 1);

  let bbVote = 0;
  if (bb.upper[i] != null && bb.lower[i] != null && bb.upper[i] !== bb.lower[i]) {
    const pct = (price - bb.lower[i]) / (bb.upper[i] - bb.lower[i]);
    bbVote = clamp((0.5 - pct) * 2, -1, 1);
  }

  let volVote = 0;
  if (volSma[i]) {
    const ratio = volumes[i] / volSma[i];
    const priceChange = closes[i] - closes[i - 1];
    const dir = priceChange > 0 ? 1 : priceChange < 0 ? -1 : 0;
    volVote = clamp((ratio - 1) * dir * 0.7, -1, 1);
  }

  const weighted =
    rsiVote * WEIGHTS.rsi +
    macdVote * WEIGHTS.macd +
    maVote * WEIGHTS.ma +
    bbVote * WEIGHTS.bb +
    volVote * WEIGHTS.vol;

  const score = Math.round(weighted * 100);

  let flag, color;
  if (score >= 60) { flag = "STRONG BUY"; color = C.buy; }
  else if (score >= 20) { flag = "BUY"; color = C.buy; }
  else if (score > -20) { flag = "HOLD"; color = C.hold; }
  else if (score > -60) { flag = "SELL"; color = C.sell; }
  else { flag = "STRONG SELL"; color = C.sell; }

  const prevClose = closes[i - 1];
  const changePct = ((price - prevClose) / prevClose) * 100;

  return {
    price,
    changePct,
    score,
    flag,
    color,
    votes: [
      { key: "RSI", label: "RSI (14)", value: rsiVal, vote: rsiVote, detail: rsiVal != null ? rsiVal.toFixed(1) : "—" },
      { key: "MACD", label: "MACD Hist", value: histVal, vote: macdVote, detail: histVal != null ? histVal.toFixed(3) : "—" },
      { key: "MA", label: "EMA9 / EMA21", value: maGap, vote: maVote, detail: ema9[i] != null ? `${ema9[i].toFixed(2)} / ${ema21[i].toFixed(2)}` : "—" },
      { key: "BB", label: "Bollinger %", value: bbVote, vote: bbVote, detail: bb.upper[i] != null ? `${(((price - bb.lower[i]) / (bb.upper[i] - bb.lower[i])) * 100).toFixed(0)}%` : "—" },
      { key: "VOL", label: "Volume vs Avg", value: volVote, vote: volVote, detail: volSma[i] ? `${((volumes[i] / volSma[i]) * 100).toFixed(0)}%` : "—" },
    ],
    sparkline: closes.slice(-30),
  };
}

/* ---------------------------------------------------------
   BACKTEST ENGINE
   Walks forward day-by-day over ~12 months of daily bars, computes the
   same confluence score at each point using only data available up to
   that day (no lookahead), flags STRONG BUY / STRONG SELL days, and
   simulates a simple rule: enter next day's open on a STRONG BUY, exit
   on the next STRONG SELL, a 10-trading-day cap, or end of data.
--------------------------------------------------------- */
function runBacktest(dailyCandles, earningsDates = [], holdCapDays = 10) {
  const earningsSet = new Set(earningsDates);
  const MIN_LOOKBACK = 30;
  const signals = []; // {index, date, score, flag, nearEarnings}

  for (let i = MIN_LOOKBACK; i < dailyCandles.length; i++) {
    const window = dailyCandles.slice(0, i + 1);
    const sig = computeSignal(window);
    if (!sig) continue;
    if (sig.flag === "STRONG BUY" || sig.flag === "STRONG SELL") {
      const near = [-2, -1, 0, 1, 2].some((off) => earningsSet.has(dailyCandles[clamp(i + off, 0, dailyCandles.length - 1)].date));
      signals.push({ index: i, date: dailyCandles[i].date, score: sig.score, flag: sig.flag, nearEarnings: near });
    }
  }

  function simulateTrades(sigSubset) {
    const trades = [];
    let cursor = -1;
    for (const s of sigSubset) {
      if (s.index <= cursor) continue; // skip overlapping signals mid-trade
      const entryIdx = Math.min(s.index + 1, dailyCandles.length - 1);
      if (entryIdx >= dailyCandles.length - 1) continue;
      const entryPrice = dailyCandles[entryIdx].open;
      const direction = s.flag === "STRONG BUY" ? 1 : -1;

      let exitIdx = Math.min(entryIdx + holdCapDays, dailyCandles.length - 1);
      // exit early if an opposite strong signal appears
      for (const other of sigSubset) {
        if (other.index > entryIdx && other.index <= exitIdx) {
          const otherDir = other.flag === "STRONG BUY" ? 1 : -1;
          if (otherDir === -direction) { exitIdx = other.index; break; }
        }
      }
      const exitPrice = dailyCandles[exitIdx].close;
      const ret = direction === 1
        ? (exitPrice - entryPrice) / entryPrice
        : (entryPrice - exitPrice) / entryPrice; // short-style framing for STRONG SELL

      trades.push({
        date: s.date, flag: s.flag, entryPrice, exitPrice,
        holdDays: exitIdx - entryIdx, returnPct: ret * 100, nearEarnings: s.nearEarnings,
      });
      cursor = exitIdx;
    }
    return trades;
  }

  const allTrades = simulateTrades(signals);
  const exEarningsTrades = simulateTrades(signals.filter((s) => !s.nearEarnings));

  function summarize(trades) {
    if (trades.length === 0) return null;
    const wins = trades.filter((t) => t.returnPct > 0);
    const avgReturn = trades.reduce((a, t) => a + t.returnPct, 0) / trades.length;
    const totalCompounded = trades.reduce((acc, t) => acc * (1 + t.returnPct / 100), 1);
    let peak = 1, running = 1, maxDD = 0;
    trades.forEach((t) => {
      running *= 1 + t.returnPct / 100;
      peak = Math.max(peak, running);
      maxDD = Math.min(maxDD, (running - peak) / peak);
    });
    return {
      count: trades.length,
      winRate: (wins.length / trades.length) * 100,
      avgReturnPct: avgReturn,
      compoundedReturnPct: (totalCompounded - 1) * 100,
      maxDrawdownPct: maxDD * 100,
      avgHoldDays: trades.reduce((a, t) => a + t.holdDays, 0) / trades.length,
    };
  }

  const first = dailyCandles[MIN_LOOKBACK].close;
  const last = dailyCandles[dailyCandles.length - 1].close;
  const buyHoldReturnPct = ((last - first) / first) * 100;

  return {
    trades: allTrades,
    summary: summarize(allTrades),
    summaryExEarnings: summarize(exEarningsTrades),
    buyHoldReturnPct,
    totalSignals: signals.length,
    earningsWindowSignals: signals.filter((s) => s.nearEarnings).length,
  };
}

/* ---------------------------------------------------------
   SMALL VISUAL COMPONENTS
--------------------------------------------------------- */
function Sparkline({ data, color }) {
  if (!data || data.length < 2) return <div style={{ width: 110, height: 32 }} />;
  const min = Math.min(...data), max = Math.max(...data);
  const range = max - min || 1;
  const w = 110, h = 32, pad = 3;
  const pts = data.map((v, i) => {
    const x = (i / (data.length - 1)) * (w - pad * 2) + pad;
    const y = h - pad - ((v - min) / range) * (h - pad * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  return (
    <svg width={w} height={h} style={{ display: "block" }}>
      <polyline points={pts.join(" ")} fill="none" stroke={color} strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

function ConfluenceRail({ votes, score }) {
  const w = 100; // percent-based viewBox
  const h = 34;
  const x = (v) => ((v + 100) / 200) * w;
  const scoreColor = score >= 20 ? C.buy : score <= -20 ? C.sell : C.hold;

  return (
    <svg viewBox={`0 0 ${w} ${h}`} width="100%" height={h} preserveAspectRatio="none" style={{ overflow: "visible" }}>
      {/* zone background */}
      <rect x="0" y="14" width={x(-20)} height="6" fill={C.sellDim} rx="3" />
      <rect x={x(-20)} y="14" width={x(20) - x(-20)} height="6" fill={C.holdDim} rx="3" />
      <rect x={x(20)} y="14" width={w - x(20)} height="6" fill={C.buyDim} rx="3" />
      {/* center line */}
      <line x1={x(0)} y1="10" x2={x(0)} y2="24" stroke={C.inkFaint} strokeWidth="0.5" />
      {/* indicator vote dots */}
      {votes.map((v) => {
        const pos = x(v.vote * 100);
        const dotColor = v.vote > 0.15 ? C.buy : v.vote < -0.15 ? C.sell : C.hold;
        return <circle key={v.key} cx={pos} cy="17" r="1.6" fill={dotColor} opacity="0.85" />;
      })}
      {/* combined score marker */}
      <polygon
        points={`${x(score)},9 ${x(score) + 2.6},17 ${x(score)},25 ${x(score) - 2.6},17`}
        fill={scoreColor}
        stroke={C.void}
        strokeWidth="0.6"
      />
    </svg>
  );
}

function FlagBadge({ flag, color }) {
  const Icon = flag.includes("BUY") ? TrendingUp : flag.includes("SELL") ? TrendingDown : Minus;
  return (
    <div
      style={{
        display: "flex", alignItems: "center", gap: 5,
        background: color + "1A", border: `1px solid ${color}44`,
        color, borderRadius: 5, padding: "3px 8px",
        fontFamily: "'IBM Plex Mono', monospace", fontSize: 11, fontWeight: 600,
        letterSpacing: "0.04em", whiteSpace: "nowrap",
      }}
    >
      <Icon size={12} strokeWidth={2.5} />
      {flag}
    </div>
  );
}

/* ---------------------------------------------------------
   TICKER ROW
--------------------------------------------------------- */
function TickerRow({ symbol, data, live, onRemove, macro, onLoadMacro, hasFinnhub }) {
  const [open, setOpen] = useState(false);
  if (!data) {
    return (
      <div style={{ padding: "16px 18px", borderBottom: `1px solid ${C.lineSoft}`, color: C.inkDim, fontFamily: "'IBM Plex Mono', monospace", fontSize: 12 }}>
        loading {symbol}…
      </div>
    );
  }
  const { price, changePct, score, flag, color, votes, sparkline } = data;
  const up = changePct >= 0;

  return (
    <div style={{ borderBottom: `1px solid ${C.lineSoft}` }}>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "88px 100px 1fr 110px 130px auto auto",
          alignItems: "center",
          gap: 14,
          padding: "13px 18px",
          cursor: "pointer",
        }}
        onClick={() => setOpen((o) => !o)}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span style={{ fontFamily: "'Space Grotesk', sans-serif", fontWeight: 700, fontSize: 16, color: C.ink }}>
            {symbol}
          </span>
        </div>

        <div>
          <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 14, color: C.ink }}>
            ${price.toFixed(2)}
          </div>
          <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 11, color: up ? C.buy : C.sell }}>
            {up ? "▲" : "▼"} {Math.abs(changePct).toFixed(2)}%
          </div>
        </div>

        <ConfluenceRail votes={votes} score={score} />

        <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 12, color: C.inkDim, textAlign: "right" }}>
          score <span style={{ color: C.ink, fontWeight: 600 }}>{score > 0 ? "+" : ""}{score}</span>
        </div>

        <FlagBadge flag={flag} color={color} />

        <div title={live ? "Live data" : "Simulated data"} style={{ display: "flex", alignItems: "center", gap: 4, color: live ? C.wire : C.inkFaint, fontSize: 10, fontFamily: "'IBM Plex Mono', monospace" }}>
          <Radio size={11} />
          {live ? "LIVE" : "DEMO"}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <Sparkline data={sparkline} color={color} />
          <ChevronDown size={15} color={C.inkDim} style={{ transform: open ? "rotate(180deg)" : "none", transition: "transform 0.15s" }} />
          <button
            onClick={(e) => { e.stopPropagation(); onRemove(symbol); }}
            style={{ background: "none", border: "none", color: C.inkFaint, cursor: "pointer", padding: 2, display: "flex" }}
            aria-label={`Remove ${symbol}`}
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {open && (
        <div style={{ padding: "4px 18px 16px 18px", background: C.panel2 }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(5, 1fr)", gap: 10 }}>
            {votes.map((v) => {
              const vc = v.vote > 0.15 ? C.buy : v.vote < -0.15 ? C.sell : C.hold;
              return (
                <div key={v.key} style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 6, padding: "9px 10px" }}>
                  <div style={{ fontFamily: "'Inter', sans-serif", fontSize: 10, color: C.inkDim, marginBottom: 4, textTransform: "uppercase", letterSpacing: "0.04em" }}>
                    {v.label}
                  </div>
                  <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 13, color: C.ink, marginBottom: 4 }}>
                    {v.detail}
                  </div>
                  <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: vc }}>
                    vote {v.vote > 0 ? "+" : ""}{v.vote.toFixed(2)}
                  </div>
                </div>
              );
            })}
          </div>

          {hasFinnhub && (
            <div style={{ marginTop: 12, background: C.panel, border: `1px solid ${C.line}`, borderRadius: 6, padding: "10px 12px" }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <span style={{ fontFamily: "'Inter', sans-serif", fontSize: 10, color: C.inkDim, textTransform: "uppercase", letterSpacing: "0.04em" }}>
                  Macro read (news sentiment overlay — separate from the score above)
                </span>
                <button
                  onClick={(e) => { e.stopPropagation(); onLoadMacro(symbol); }}
                  style={{ background: C.wire + "22", border: `1px solid ${C.wire}66`, color: C.wire, borderRadius: 4, padding: "4px 8px", fontSize: 11, cursor: "pointer", fontFamily: "'Inter', sans-serif" }}
                >
                  {macro?.loadingNews ? "Reading…" : "Check macro read"}
                </button>
              </div>
              {macro?.news && (
                <div style={{ marginTop: 8, fontFamily: "'Inter', sans-serif", fontSize: 12.5, color: C.ink, lineHeight: 1.5 }}>
                  <span style={{ color: macro.news.sentiment > 0.15 ? C.buy : macro.news.sentiment < -0.15 ? C.sell : C.hold, fontFamily: "'IBM Plex Mono', monospace", fontWeight: 600, marginRight: 6 }}>
                    {macro.news.sentiment > 0 ? "+" : ""}{macro.news.sentiment.toFixed(2)}
                  </span>
                  {macro.news.summary}
                </div>
              )}
              {macro?.newsError && (
                <div style={{ marginTop: 8, fontSize: 12, color: C.sell, fontFamily: "'Inter', sans-serif" }}>{macro.newsError}</div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/* ---------------------------------------------------------
   MAIN APP
--------------------------------------------------------- */
const REFRESH_OPTIONS = [
  { label: "15s", ms: 15000 },
  { label: "30s", ms: 30000 },
  { label: "1m", ms: 60000 },
  { label: "5m", ms: 300000 },
];

export default function ConfluenceApp() {
  const [watchlist, setWatchlist] = useState(["SPY", "QQQ", "AAPL", "NVDA"]);
  const [candlesBySymbol, setCandlesBySymbol] = useState({});
  const [signalBySymbol, setSignalBySymbol] = useState({});
  const [addValue, setAddValue] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [dataProvider, setDataProvider] = useState("twelvedata"); // 'twelvedata' | 'alphavantage'
  const [finnhubKey, setFinnhubKey] = useState("");
  const [showSettings, setShowSettings] = useState(false);
  const [refreshMs, setRefreshMs] = useState(30000);
  const [lastUpdated, setLastUpdated] = useState(null);
  const [errors, setErrors] = useState({});
  const [macroBySymbol, setMacroBySymbol] = useState({}); // { SYM: { earningsDates, loadingNews, news } }
  const [backtestResults, setBacktestResults] = useState(null);
  const [backtestLoading, setBacktestLoading] = useState(false);
  const [backtestError, setBacktestError] = useState("");
  const tickRef = useRef(0);

  const isLive = apiKey.trim().length > 0;

  // initialize / backfill candles when watchlist changes
  useEffect(() => {
    setCandlesBySymbol((prev) => {
      const next = { ...prev };
      watchlist.forEach((sym) => {
        if (!next[sym]) next[sym] = genInitialCandles(sym, 60).candles;
      });
      Object.keys(next).forEach((sym) => {
        if (!watchlist.includes(sym)) delete next[sym];
      });
      return next;
    });
  }, [watchlist]);

  const refreshAll = useCallback(async () => {
    tickRef.current += 1;
    const tick = tickRef.current;
    const updatedCandles = {};
    const updatedErrors = {};

    await Promise.all(
      watchlist.map(async (sym) => {
        if (isLive) {
          try {
            const live = await fetchLiveCandles(sym, apiKey, dataProvider);
            updatedCandles[sym] = live;
            return;
          } catch (e) {
            updatedErrors[sym] = "Live fetch failed — using simulated data";
          }
        }
        setCandlesBySymbol((prev) => {
          const base = prev[sym] || genInitialCandles(sym, 60).candles;
          const nc = nextCandle(sym, base, tick);
          const rolled = [...base.slice(1), nc];
          updatedCandles[sym] = rolled;
          return prev;
        });
      })
    );

    setCandlesBySymbol((prev) => {
      const next = { ...prev };
      Object.entries(updatedCandles).forEach(([sym, candles]) => {
        next[sym] = candles;
      });
      return next;
    });
    setErrors(updatedErrors);
    setLastUpdated(new Date());
  }, [watchlist, isLive, apiKey]);

  // recompute signals whenever candles change
  useEffect(() => {
    const next = {};
    Object.entries(candlesBySymbol).forEach(([sym, candles]) => {
      next[sym] = computeSignal(candles);
    });
    setSignalBySymbol(next);
  }, [candlesBySymbol]);

  // initial compute + interval loop
  useEffect(() => {
    refreshAll();
    const id = setInterval(refreshAll, refreshMs);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchlist, refreshMs, isLive, apiKey, dataProvider]);

  async function loadMacroRead(sym) {
    if (!finnhubKey.trim()) return;
    setMacroBySymbol((prev) => ({ ...prev, [sym]: { ...(prev[sym] || {}), loadingNews: true } }));
    try {
      const headlines = await fetchCompanyNews(sym, finnhubKey);
      const read = await getMacroRead(sym, headlines);
      setMacroBySymbol((prev) => ({ ...prev, [sym]: { ...(prev[sym] || {}), loadingNews: false, news: read, headlines } }));
    } catch (e) {
      setMacroBySymbol((prev) => ({ ...prev, [sym]: { ...(prev[sym] || {}), loadingNews: false, newsError: "Couldn't load a macro read — check your Finnhub key." } }));
    }
  }

  async function runBacktestForWatchlist() {
    setBacktestLoading(true);
    setBacktestError("");
    const isLiveBT = apiKey.trim().length > 0;
    const results = {};
    try {
      await Promise.all(
        watchlist.map(async (sym) => {
          let daily;
          try {
            daily = isLiveBT ? await fetchHistoricalDaily(sym, apiKey, dataProvider, 260) : genSimulatedYear(sym, 260);
          } catch (e) {
            daily = genSimulatedYear(sym, 260);
          }
          let earningsDates = [];
          if (finnhubKey.trim() && daily.length) {
            try {
              earningsDates = await fetchEarningsDates(sym, finnhubKey, daily[0].date, daily[daily.length - 1].date);
            } catch (e) { /* earnings overlay optional — proceed without it */ }
          }
          results[sym] = { ...runBacktest(daily, earningsDates), isLive: isLiveBT, hasEarnings: earningsDates.length > 0 };
        })
      );
      setBacktestResults(results);
    } catch (e) {
      setBacktestError("Backtest failed to run. Check your API key and try again.");
    }
    setBacktestLoading(false);
  }

  function addTicker(e) {
    e.preventDefault();
    const sym = addValue.trim().toUpperCase();
    if (!sym) return;
    if (!watchlist.includes(sym)) setWatchlist((w) => [...w, sym]);
    setAddValue("");
  }
  function removeTicker(sym) {
    setWatchlist((w) => w.filter((s) => s !== sym));
  }

  return (
    <div style={{ minHeight: "100vh", background: C.void, fontFamily: "'Inter', sans-serif" }}>
      <style>{`
        ${FONT_IMPORT}
        * { box-sizing: border-box; }
        ::selection { background: ${C.wire}55; }
        input:focus, button:focus-visible { outline: 2px solid ${C.wire}; outline-offset: 1px; }
        @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
        .spin { animation: spin 0.9s linear infinite; }
        @media (prefers-reduced-motion: reduce) { * { transition: none !important; animation: none !important; } }
      `}</style>

      {/* HEADER */}
      <div style={{ borderBottom: `1px solid ${C.line}`, padding: "16px 22px", display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
        <div style={{ display: "flex", alignItems: "baseline", gap: 10 }}>
          <span style={{ fontFamily: "'Space Grotesk', sans-serif", fontWeight: 700, fontSize: 20, color: C.ink, letterSpacing: "-0.01em" }}>
            CONFLUENCE
          </span>
          <span style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 11, color: C.inkFaint }}>
            signal engine
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 4, fontFamily: "'IBM Plex Mono', monospace", fontSize: 11, color: C.inkDim }}>
            {lastUpdated && <>updated {lastUpdated.toLocaleTimeString()}</>}
          </div>
          <select
            value={refreshMs}
            onChange={(e) => setRefreshMs(Number(e.target.value))}
            style={{ background: C.panel, border: `1px solid ${C.line}`, color: C.ink, fontFamily: "'IBM Plex Mono', monospace", fontSize: 12, borderRadius: 5, padding: "6px 8px" }}
          >
            {REFRESH_OPTIONS.map((o) => (
              <option key={o.ms} value={o.ms}>refresh {o.label}</option>
            ))}
          </select>
          <button
            onClick={refreshAll}
            style={{ display: "flex", alignItems: "center", gap: 6, background: C.panel, border: `1px solid ${C.line}`, color: C.ink, borderRadius: 5, padding: "6px 10px", cursor: "pointer", fontFamily: "'Inter', sans-serif", fontSize: 12 }}
          >
            <RefreshCw size={13} /> Refresh
          </button>
          <button
            onClick={() => setShowSettings((s) => !s)}
            style={{ display: "flex", alignItems: "center", gap: 6, background: showSettings ? C.wire + "22" : C.panel, border: `1px solid ${showSettings ? C.wire : C.line}`, color: C.ink, borderRadius: 5, padding: "6px 10px", cursor: "pointer", fontFamily: "'Inter', sans-serif", fontSize: 12 }}
          >
            <Settings size={13} /> Data source
          </button>
        </div>
      </div>

      {/* SETTINGS PANEL */}
      {showSettings && (
        <div style={{ borderBottom: `1px solid ${C.line}`, background: C.panel, padding: "16px 22px" }}>
          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginBottom: 8 }}>
            <label style={{ fontFamily: "'Inter', sans-serif", fontSize: 12, color: C.inkDim }}>
              Price data provider
            </label>
            <select
              value={dataProvider}
              onChange={(e) => setDataProvider(e.target.value)}
              style={{ background: C.void, border: `1px solid ${C.line}`, color: C.ink, fontFamily: "'IBM Plex Mono', monospace", fontSize: 12, borderRadius: 5, padding: "7px 8px" }}
            >
              <option value="twelvedata">Twelve Data</option>
              <option value="alphavantage">Alpha Vantage</option>
            </select>
            <input
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={dataProvider === "alphavantage" ? "paste Alpha Vantage key" : "paste Twelve Data key — leave blank for demo mode"}
              style={{ flex: 1, minWidth: 220, background: C.void, border: `1px solid ${C.line}`, color: C.ink, borderRadius: 5, padding: "8px 10px", fontFamily: "'IBM Plex Mono', monospace", fontSize: 12 }}
            />
            <div style={{ display: "flex", alignItems: "center", gap: 5, fontFamily: "'IBM Plex Mono', monospace", fontSize: 11, color: isLive ? C.wire : C.inkFaint }}>
              <Radio size={11} /> {isLive ? "LIVE MODE" : "DEMO MODE"}
            </div>
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "flex-start", color: C.inkDim, fontSize: 12, fontFamily: "'Inter', sans-serif", lineHeight: 1.5, marginBottom: 14 }}>
            <Info size={14} style={{ flexShrink: 0, marginTop: 2 }} />
            {dataProvider === "alphavantage" ? (
              <span>
                Alpha Vantage's free tier is tight: 25 requests/day and 5/minute. Each ticker's live refresh and each
                backtest both cost one call per symbol, so keep the watchlist short (2–4 tickers), use a slow refresh
                (1m or 5m), and expect the backtest to use up most of your daily quota in one run.
              </span>
            ) : (
              <span>
                Get a free key at twelvedata.com (no card required, ~800 requests/day). Without a key, every ticker
                runs on simulated price action so the whole engine is fully usable right now. With a key, real 15-minute
                candles feed the same indicator math — and the same key powers the 12-month backtest below.
              </span>
            )}
          </div>

          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginBottom: 8, paddingTop: 12, borderTop: `1px solid ${C.line}` }}>
            <label style={{ fontFamily: "'Inter', sans-serif", fontSize: 12, color: C.inkDim }}>
              Finnhub API key (optional — earnings + news overlay)
            </label>
            <input
              value={finnhubKey}
              onChange={(e) => setFinnhubKey(e.target.value)}
              placeholder="paste key to see earnings windows and a live macro/news read"
              style={{ flex: 1, minWidth: 260, background: C.void, border: `1px solid ${C.line}`, color: C.ink, borderRadius: 5, padding: "8px 10px", fontFamily: "'IBM Plex Mono', monospace", fontSize: 12 }}
            />
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "flex-start", color: C.inkDim, fontSize: 12, fontFamily: "'Inter', sans-serif", lineHeight: 1.5 }}>
            <Info size={14} style={{ flexShrink: 0, marginTop: 2 }} />
            <span>
              Also free at finnhub.io. This never changes the quantitative score — it adds a separate, visible
              overlay: an earnings-window badge on rows and signals, plus a macro/news read you can pull on demand
              per ticker in its detail view.
            </span>
          </div>
        </div>
      )}

      {/* ADD TICKER */}
      <div style={{ padding: "16px 22px 8px 22px" }}>
        <form onSubmit={addTicker} style={{ display: "flex", gap: 8 }}>
          <input
            value={addValue}
            onChange={(e) => setAddValue(e.target.value)}
            placeholder="Add ticker (e.g. MSFT, IWM)"
            style={{ background: C.panel, border: `1px solid ${C.line}`, color: C.ink, borderRadius: 5, padding: "8px 12px", fontFamily: "'IBM Plex Mono', monospace", fontSize: 12, width: 220 }}
          />
          <button type="submit" style={{ display: "flex", alignItems: "center", gap: 6, background: C.wire + "22", border: `1px solid ${C.wire}66`, color: C.wire, borderRadius: 5, padding: "8px 12px", cursor: "pointer", fontFamily: "'Inter', sans-serif", fontSize: 12, fontWeight: 600 }}>
            <Plus size={13} /> Add
          </button>
        </form>
      </div>

      {/* COLUMN LABELS */}
      <div style={{ padding: "0 22px" }}>
        <div style={{ display: "grid", gridTemplateColumns: "88px 100px 1fr 110px 130px auto auto", gap: 14, padding: "0 18px 8px 18px", fontFamily: "'Inter', sans-serif", fontSize: 10, color: C.inkFaint, textTransform: "uppercase", letterSpacing: "0.06em" }}>
          <div>Ticker</div>
          <div>Price</div>
          <div>Confluence rail (sell ← → buy)</div>
          <div style={{ textAlign: "right" }}>Score</div>
          <div>Flag</div>
          <div>Source</div>
          <div>Trend</div>
        </div>
      </div>

      {/* WATCHLIST */}
      <div style={{ margin: "0 22px", background: C.panel, border: `1px solid ${C.line}`, borderRadius: 8, overflow: "hidden" }}>
        {watchlist.length === 0 && (
          <div style={{ padding: 24, textAlign: "center", color: C.inkDim, fontFamily: "'Inter', sans-serif", fontSize: 13 }}>
            Your watchlist is empty — add a ticker above to start scoring it.
          </div>
        )}
        {watchlist.map((sym) => (
          <TickerRow
            key={sym}
            symbol={sym}
            data={signalBySymbol[sym]}
            live={isLive && !errors[sym]}
            onRemove={removeTicker}
            macro={macroBySymbol[sym]}
            onLoadMacro={loadMacroRead}
            hasFinnhub={finnhubKey.trim().length > 0}
          />
        ))}
      </div>

      {/* BACKTEST */}
      <div style={{ margin: "22px", padding: "18px 20px", border: `1px solid ${C.line}`, borderRadius: 8, background: C.panel }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10, marginBottom: 6 }}>
          <div>
            <div style={{ fontFamily: "'Space Grotesk', sans-serif", fontWeight: 700, fontSize: 15, color: C.ink }}>
              12-month backtest
            </div>
            <div style={{ fontFamily: "'Inter', sans-serif", fontSize: 12, color: C.inkDim, marginTop: 2 }}>
              Runs the same confluence engine day-by-day over the past year and simulates trades entered on every STRONG BUY / STRONG SELL.
            </div>
          </div>
          <button
            onClick={runBacktestForWatchlist}
            disabled={backtestLoading}
            style={{ display: "flex", alignItems: "center", gap: 6, background: C.wire + "22", border: `1px solid ${C.wire}66`, color: C.wire, borderRadius: 5, padding: "8px 14px", cursor: backtestLoading ? "default" : "pointer", fontFamily: "'Inter', sans-serif", fontSize: 12, fontWeight: 600, opacity: backtestLoading ? 0.6 : 1 }}
          >
            <RefreshCw size={13} className={backtestLoading ? "spin" : ""} /> {backtestLoading ? "Running…" : "Run 12-month backtest"}
          </button>
        </div>

        {!isLive && (
          <div style={{ display: "flex", gap: 8, alignItems: "flex-start", color: C.hold, fontSize: 12, fontFamily: "'Inter', sans-serif", lineHeight: 1.5, marginTop: 10, background: C.holdDim + "55", border: `1px solid ${C.hold}44`, borderRadius: 6, padding: "8px 10px" }}>
            <Info size={14} style={{ flexShrink: 0, marginTop: 2 }} />
            <span>No Twelve Data key is set, so this will run on simulated demo data — useful for checking the mechanics, but the numbers below won't reflect real market performance. Add a key above for a real 12-month backtest.</span>
          </div>
        )}

        {backtestError && <div style={{ marginTop: 10, color: C.sell, fontSize: 12, fontFamily: "'IBM Plex Mono', monospace" }}>{backtestError}</div>}

        {backtestResults && (
          <div style={{ marginTop: 14, overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontFamily: "'IBM Plex Mono', monospace", fontSize: 12 }}>
              <thead>
                <tr style={{ color: C.inkFaint, textTransform: "uppercase", fontSize: 10, letterSpacing: "0.04em", fontFamily: "'Inter', sans-serif" }}>
                  <td style={{ padding: "6px 10px" }}>Ticker</td>
                  <td style={{ padding: "6px 10px" }}>Data</td>
                  <td style={{ padding: "6px 10px" }}>Signals</td>
                  <td style={{ padding: "6px 10px" }}>Trades</td>
                  <td style={{ padding: "6px 10px" }}>Win rate</td>
                  <td style={{ padding: "6px 10px" }}>Avg trade</td>
                  <td style={{ padding: "6px 10px" }}>Strategy (compounded)</td>
                  <td style={{ padding: "6px 10px" }}>Buy & hold</td>
                  <td style={{ padding: "6px 10px" }}>Max drawdown</td>
                  <td style={{ padding: "6px 10px" }}>Ex-earnings win rate</td>
                </tr>
              </thead>
              <tbody>
                {Object.entries(backtestResults).map(([sym, r]) => {
                  const s = r.summary;
                  const sx = r.summaryExEarnings;
                  return (
                    <tr key={sym} style={{ borderTop: `1px solid ${C.lineSoft}` }}>
                      <td style={{ padding: "8px 10px", color: C.ink, fontWeight: 600 }}>{sym}</td>
                      <td style={{ padding: "8px 10px", color: r.isLive ? C.wire : C.inkFaint }}>{r.isLive ? "LIVE" : "DEMO"}</td>
                      <td style={{ padding: "8px 10px", color: C.inkDim }}>{r.totalSignals}{r.hasEarnings ? ` (${r.earningsWindowSignals} near earnings)` : ""}</td>
                      <td style={{ padding: "8px 10px", color: C.inkDim }}>{s ? s.count : "—"}</td>
                      <td style={{ padding: "8px 10px", color: s ? (s.winRate >= 50 ? C.buy : C.sell) : C.inkFaint }}>{s ? `${s.winRate.toFixed(0)}%` : "—"}</td>
                      <td style={{ padding: "8px 10px", color: s ? (s.avgReturnPct >= 0 ? C.buy : C.sell) : C.inkFaint }}>{s ? `${s.avgReturnPct >= 0 ? "+" : ""}${s.avgReturnPct.toFixed(2)}%` : "—"}</td>
                      <td style={{ padding: "8px 10px", color: s ? (s.compoundedReturnPct >= 0 ? C.buy : C.sell) : C.inkFaint, fontWeight: 600 }}>{s ? `${s.compoundedReturnPct >= 0 ? "+" : ""}${s.compoundedReturnPct.toFixed(1)}%` : "—"}</td>
                      <td style={{ padding: "8px 10px", color: r.buyHoldReturnPct >= 0 ? C.buy : C.sell }}>{`${r.buyHoldReturnPct >= 0 ? "+" : ""}${r.buyHoldReturnPct.toFixed(1)}%`}</td>
                      <td style={{ padding: "8px 10px", color: C.sell }}>{s ? `${s.maxDrawdownPct.toFixed(1)}%` : "—"}</td>
                      <td style={{ padding: "8px 10px", color: sx ? (sx.winRate >= 50 ? C.buy : C.sell) : C.inkFaint }}>{r.hasEarnings ? (sx ? `${sx.winRate.toFixed(0)}%` : "—") : "no key"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <div style={{ marginTop: 12, fontFamily: "'Inter', sans-serif", fontSize: 11.5, color: C.inkDim, lineHeight: 1.6 }}>
              "Strategy (compounded)" assumes each signal's trade return compounds sequentially with no overlap — it ignores position sizing, slippage, spread, and commissions, all of which reduce real results. "Ex-earnings win rate" recalculates win rate after dropping every signal that fell within 2 trading days of a reported earnings date, so you can see how much of the edge (or damage) came from earnings-driven volatility specifically.
            </div>
          </div>
        )}
      </div>

      {Object.keys(errors).length > 0 && (
        <div style={{ margin: "10px 22px 0 22px", fontFamily: "'IBM Plex Mono', monospace", fontSize: 11, color: C.sell }}>
          {Object.entries(errors).map(([sym, msg]) => <div key={sym}>{sym}: {msg}</div>)}
        </div>
      )}

      {/* FOOTER / DISCLAIMER */}
      <div style={{ margin: "22px", padding: "14px 16px", border: `1px solid ${C.line}`, borderRadius: 8, background: C.panel2, color: C.inkDim, fontFamily: "'Inter', sans-serif", fontSize: 11.5, lineHeight: 1.6 }}>
        Educational tool, not financial advice. Scores combine RSI, MACD, EMA crossover, Bollinger Band position and
        volume into a single weighted confluence reading — they reflect historical price behavior, lag real-time
        moves, and can produce false signals. Nothing here predicts future returns. Always size positions with your
        own risk management and, for real capital, verify with a licensed advisor.
      </div>
    </div>
  );
}
