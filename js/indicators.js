export function calcEMA(values, period) {
  const k = 2 / (period + 1);
  const out = new Array(values.length).fill(null);
  if (values.length < period) return out;
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let prev = sum / period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

export function calcRSI(closes, period = 14) {
  const out = new Array(closes.length).fill(null);
  if (closes.length <= period) return out;
  let gainSum = 0, lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gainSum += diff;
    else lossSum -= diff;
  }
  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

export function calcMACD(closes, fast = 12, slow = 26, signal = 9) {
  const emaFast = calcEMA(closes, fast);
  const emaSlow = calcEMA(closes, slow);
  const dif = closes.map((_, i) =>
    emaFast[i] !== null && emaSlow[i] !== null ? emaFast[i] - emaSlow[i] : null
  );
  const validDif = dif.filter((v) => v !== null);
  const deaRaw = calcEMA(validDif, signal);
  const dea = new Array(closes.length).fill(null);
  const hist = new Array(closes.length).fill(null);
  let idx = 0;
  for (let i = 0; i < closes.length; i++) {
    if (dif[i] !== null) {
      dea[i] = deaRaw[idx];
      if (dea[i] !== null) hist[i] = (dif[i] - dea[i]) * 2;
      idx++;
    }
  }
  return { dif, dea, hist };
}

export function calcATR(candles, period = 14) {
  const tr = candles.map((c, i) => {
    if (i === 0) return c.high - c.low;
    const prevClose = candles[i - 1].close;
    return Math.max(c.high - c.low, Math.abs(c.high - prevClose), Math.abs(c.low - prevClose));
  });
  const out = new Array(candles.length).fill(null);
  if (tr.length < period) return out;
  let sum = 0;
  for (let i = 0; i < period; i++) sum += tr[i];
  let prev = sum / period;
  out[period - 1] = prev;
  for (let i = period; i < tr.length; i++) {
    prev = (prev * (period - 1) + tr[i]) / period;
    out[i] = prev;
  }
  return out;
}

export function calcBOLL(closes, period = 20, mult = 2) {
  const mid = new Array(closes.length).fill(null);
  const upper = new Array(closes.length).fill(null);
  const lower = new Array(closes.length).fill(null);
  for (let i = period - 1; i < closes.length; i++) {
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) sum += closes[j];
    const mean = sum / period;
    let sq = 0;
    for (let j = i - period + 1; j <= i; j++) sq += (closes[j] - mean) ** 2;
    const std = Math.sqrt(sq / period);
    mid[i] = mean;
    upper[i] = mean + mult * std;
    lower[i] = mean - mult * std;
  }
  return { mid, upper, lower };
}

export function calcHV(closes, period = 20, annualFactor = 365) {
  const out = new Array(closes.length).fill(null);
  const logRets = [null];
  for (let i = 1; i < closes.length; i++) {
    logRets.push(Math.log(closes[i] / closes[i - 1]));
  }
  for (let i = period; i < closes.length; i++) {
    const slice = logRets.slice(i - period + 1, i + 1);
    const mean = slice.reduce((a, b) => a + b, 0) / period;
    const variance = slice.reduce((a, b) => a + (b - mean) ** 2, 0) / (period - 1);
    out[i] = Math.sqrt(variance * annualFactor) * 100;
  }
  return out;
}

export function calcADX(candles, period = 14) {
  const len = candles.length;
  const out = new Array(len).fill(null);
  if (len < period * 2) return out;
  const plusDM = [0], minusDM = [0], tr = [candles[0].high - candles[0].low];
  for (let i = 1; i < len; i++) {
    const upMove = candles[i].high - candles[i - 1].high;
    const downMove = candles[i - 1].low - candles[i].low;
    plusDM.push(upMove > downMove && upMove > 0 ? upMove : 0);
    minusDM.push(downMove > upMove && downMove > 0 ? downMove : 0);
    tr.push(
      Math.max(
        candles[i].high - candles[i].low,
        Math.abs(candles[i].high - candles[i - 1].close),
        Math.abs(candles[i].low - candles[i - 1].close)
      )
    );
  }
  let smTR = 0, smPlus = 0, smMinus = 0;
  for (let i = 1; i <= period; i++) {
    smTR += tr[i]; smPlus += plusDM[i]; smMinus += minusDM[i];
  }
  const dxList = [];
  for (let i = period; i < len; i++) {
    if (i > period) {
      smTR = smTR - smTR / period + tr[i];
      smPlus = smPlus - smPlus / period + plusDM[i];
      smMinus = smMinus - smMinus / period + minusDM[i];
    }
    const pDI = smTR ? (100 * smPlus) / smTR : 0;
    const mDI = smTR ? (100 * smMinus) / smTR : 0;
    const dx = pDI + mDI ? (100 * Math.abs(pDI - mDI)) / (pDI + mDI) : 0;
    dxList.push({ idx: i, dx });
  }
  if (dxList.length >= period) {
    let adx = dxList.slice(0, period).reduce((a, b) => a + b.dx, 0) / period;
    out[dxList[period - 1].idx] = adx;
    for (let i = period; i < dxList.length; i++) {
      adx = (adx * (period - 1) + dxList[i].dx) / period;
      out[dxList[i].idx] = adx;
    }
  }
  return out;
}

export function computeAllIndicators(candles) {
  const closes = candles.map((c) => c.close);
  return {
    ema20: calcEMA(closes, 20),
    ema50: calcEMA(closes, 50),
    ema200: calcEMA(closes, 200),
    rsi14: calcRSI(closes, 14),
    macd: calcMACD(closes),
    atr14: calcATR(candles, 14),
    boll: calcBOLL(closes, 20, 2),
    hv20: calcHV(closes, 20),
    adx14: calcADX(candles, 14)
  };
}
