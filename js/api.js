import { getConfig, dbPut, dbGet } from './storage.js';

const lastCallMap = new Map();
const requestQueues = new Map();
const MIN_INTERVAL_MS = 350;

function rateLimit(key) {
  const previous = requestQueues.get(key) || Promise.resolve();
  const current = previous.catch(() => {}).then(async () => {
    const wait = MIN_INTERVAL_MS - (Date.now() - (lastCallMap.get(key) || 0));
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    lastCallMap.set(key, Date.now());
  });
  requestQueues.set(key, current);
  return current;
}

async function fetchWithTimeout(url, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: controller.signal, cache: 'no-store' });
  } finally {
    clearTimeout(timer);
  }
}

function toOkxInstId(symbol) {
  const base = symbol.replace('USDT', '');
  return `${base}-USDT-SWAP`;
}

function intervalMs(tf) {
  return ({ '15m': 900000, '1h': 3600000, '4h': 14400000, '1d': 86400000 })[tf] || 3600000;
}

function toOkxBar(tf) {
  const map = { '15m': '15m', '1h': '1H', '4h': '4H', '1d': '1Dutc' };
  return map[tf] || '1H';
}

async function fetchBinanceKlines(symbol, interval, limit = 300) {
  await rateLimit('binance');
  const url = `https://fapi.binance.com/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`;
  const res = await fetchWithTimeout(url);
  if (!res.ok) throw new Error(`Binance HTTP ${res.status}`);
  const data = await res.json();
  const now = Date.now();
  return data
    .filter((k) => Number(k[0]) + intervalMs(interval) <= now)
    .map((k) => ({
      time: Number(k[0]),
      open: Number(k[1]), high: Number(k[2]), low: Number(k[3]),
      close: Number(k[4]), volume: Number(k[5])
    }))
    .filter((k) => [k.time, k.open, k.high, k.low, k.close, k.volume].every(Number.isFinite) && k.open > 0 && k.high > 0 && k.low > 0 && k.close > 0);
}

async function fetchOkxKlines(symbol, interval, limit = 300) {
  await rateLimit('okx');
  const instId = toOkxInstId(symbol);
  const bar = toOkxBar(interval);
  const url = `https://www.okx.com/api/v5/market/candles?instId=${instId}&bar=${bar}&limit=${Math.min(limit, 300)}`;
  const res = await fetchWithTimeout(url);
  if (!res.ok) throw new Error(`OKX HTTP ${res.status}`);
  const json = await res.json();
  if (json.code !== '0' || !Array.isArray(json.data)) throw new Error('OKX payload invalid');
  return json.data
    .filter((k) => k[8] === '1')
    .map((k) => ({
      time: Number(k[0]),
      open: Number(k[1]), high: Number(k[2]), low: Number(k[3]),
      close: Number(k[4]), volume: Number(k[5])
    }))
    .filter((k) => [k.time, k.open, k.high, k.low, k.close, k.volume].every(Number.isFinite) && k.open > 0 && k.high > 0 && k.low > 0 && k.close > 0)
    .reverse();
}

function generateFallbackSyntheticKlines(symbol, interval, count = 250) {
  const stepMs = { '15m': 900000, '1h': 3600000, '4h': 14400000, '1d': 86400000 }[interval] || 3600000;
  const seedBase = { BTCUSDT: 94500, ETHUSDT: 3350, SOLUSDT: 215, BNBUSDT: 685 }[symbol] || 100;
  let price = seedBase;
  const now = Math.floor(Date.now() / stepMs) * stepMs;
  const list = [];
  for (let i = count; i >= 0; i--) {
    const t = now - i * stepMs;
    const wave = Math.sin(i * 0.14) * 0.008 + Math.cos(i * 0.05) * 0.005;
    const open = price;
    const close = +(open * (1 + wave)).toFixed(2);
    const high = +(Math.max(open, close) * 1.004).toFixed(2);
    const low = +(Math.min(open, close) * 0.996).toFixed(2);
    list.push({ time: t, open, high, low, close, volume: +(1200 + Math.abs(wave) * 90000).toFixed(2) });
    price = close;
  }
  return list;
}

export async function getMarketKlines(symbol, interval, limit = 300) {
  const cfg = getConfig();
  const order = cfg.primarySource === 'okx' ? ['okx', 'binance'] : ['binance', 'okx'];
  const cacheId = `${symbol}_${interval}`;

  for (const src of order) {
    try {
      const candles =
        src === 'binance'
          ? await fetchBinanceKlines(symbol, interval, limit)
          : await fetchOkxKlines(symbol, interval, limit);
      if (candles && candles.length > 20) {
        await dbPut('klines', { id: cacheId, source: src.toUpperCase(), updatedAt: Date.now(), candles });
        return { source: src.toUpperCase(), candles, isFallback: false, isSynthetic: false };
      }
    } catch (err) {
      console.warn(`[API] ${src} failed for ${symbol} ${interval}:`, err.message);
    }
  }

  const cached = await dbGet('klines', cacheId);
  if (cached && cached.candles?.length) {
    return { source: `${cached.source}(CACHE)`, candles: cached.candles, isFallback: true, isSynthetic: false, cacheUpdatedAt: cached.updatedAt };
  }

  return {
    source: 'SIM-FEED（模拟数据，非真实行情）',
    candles: generateFallbackSyntheticKlines(symbol, interval, limit),
    isFallback: true,
    isSynthetic: true
  };
}
export async function getMarketPrice(symbol) {
  const cfg = getConfig();
  const order = cfg.primarySource === 'okx'
    ? ['okx', 'binance']
    : ['binance', 'okx'];

  for (const src of order) {
    try {
      await rateLimit(src);

      let url;

      if (src === 'binance') {
        url = `https://fapi.binance.com/fapi/v1/ticker/price?symbol=${symbol}`;
      } else {
        url = `https://www.okx.com/api/v5/market/ticker?instId=${toOkxInstId(symbol)}`;
      }

      const res = await fetchWithTimeout(url, 10000);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);

      const json = await res.json();
      const price = src === 'binance'
        ? Number(json.price)
        : Number(json.data?.[0]?.last);

      if (!Number.isFinite(price) || price <= 0) {
        throw new Error('价格数据无效');
      }

      return {
        symbol,
        price,
        source: src.toUpperCase(),
        updatedAt: Date.now(),
        isFallback: false
      };
    } catch (err) {
      console.warn(`[API] ${src} price failed:`, err.message);
    }
  }

  return {
    symbol,
    price: null,
    source: 'UNAVAILABLE',
    updatedAt: Date.now(),
    isFallback: true
  };
}
