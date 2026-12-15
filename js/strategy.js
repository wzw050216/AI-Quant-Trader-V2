import { computeAllIndicators } from './indicators.js';

export function evaluateSingleTimeframe(candles, index = candles.length - 1) {
  if (!candles || candles.length < 60 || index < 50) {
    return { score: 0, bias: 'NEUTRAL', factors: [] };
  }
  const ind = computeAllIndicators(candles);
  const c = candles[index].close;
  const e20 = ind.ema20[index];
  const e50 = ind.ema50[index];
  const e200 = ind.ema200[index];
  const rsi = ind.rsi14[index];
  const hist = ind.macd.hist[index];
  const adx = ind.adx14[index];

  let score = 0;
  const factors = [];

  // 1. 均线排列 (+/- 40)
  if (e20 && e50) {
    if (c > e20 && e20 > e50) {
      score += 30;
      factors.push({ name: '均线多头排列 (Close>EMA20>EMA50)', impact: '+30' });
    } else if (c < e20 && e20 < e50) {
      score -= 30;
      factors.push({ name: '均线空头排列 (Close<EMA20<EMA50)', impact: '-30' });
    }
    if (e200) {
      const macro = c > e200 ? 10 : -10;
      score += macro;
      factors.push({ name: c > e200 ? '价格位于EMA200牛熊线上方' : '价格位于EMA200牛熊线下方', impact: macro > 0 ? '+10' : '-10' });
    }
  }

  // 2. MACD 动能 (+/- 30)
  if (hist !== null) {
    const mScore = hist > 0 ? 30 : -30;
    score += mScore;
    factors.push({ name: hist > 0 ? 'MACD 柱状线多头动能' : 'MACD 柱状线空头动能', impact: mScore > 0 ? '+30' : '-30' });
  }

  // 3. RSI 强弱过滤 (+/- 30)
  if (rsi !== null) {
    if (rsi > 55 && rsi < 75) {
      score += 30;
      factors.push({ name: `RSI(${rsi.toFixed(1)}) 处于强势多头区间`, impact: '+30' });
    } else if (rsi < 45 && rsi > 25) {
      score -= 30;
      factors.push({ name: `RSI(${rsi.toFixed(1)}) 处于弱势空头区间`, impact: '-30' });
    } else if (rsi >= 75) {
      score -= 10;
      factors.push({ name: `RSI(${rsi.toFixed(1)}) 超买警惕回调`, impact: '-10' });
    } else if (rsi <= 25) {
      score += 10;
      factors.push({ name: `RSI(${rsi.toFixed(1)}) 超卖关注反弹`, impact: '+10' });
    }
  }

  score = Math.max(-100, Math.min(100, score));
  const regime = adx && adx >= 25 ? `趋势市 (ADX ${adx.toFixed(1)})` : `震荡市 (ADX ${(adx || 0).toFixed(1)})`;
  return { score, regime, factors };
}

export function evaluateMultiTimeframe({ candles1d, candles4h, candles1h }) {
  const r1d = evaluateSingleTimeframe(candles1d);
  const r4h = evaluateSingleTimeframe(candles4h);
  const r1h = evaluateSingleTimeframe(candles1h);

  const composite = Math.round(r1d.score * 0.4 + r4h.score * 0.4 + r1h.score * 0.2);

  let action = '观望 / 震荡过滤';
  if (composite >= 45) action = '强烈看多 (偏多主升)';
  else if (composite >= 20) action = '温和看多 (逢低试多)';
  else if (composite <= -45) action = '强烈看空 (偏空主跌)';
  else if (composite <= -20) action = '温和看空 (逢高试空)';

  return {
    composite,
    action,
    regime: r4h.regime,
    breakdown: [
      { tf: '1D 日线 (权重40%)', score: r1d.score, regime: r1d.regime },
      { tf: '4H 四小时 (权重40%)', score: r4h.score, regime: r4h.regime },
      { tf: '1H 一小时 (权重20%)', score: r1h.score, regime: r1h.regime }
    ],
    factors: [
      ...r1d.factors.map((f) => ({ ...f, name: `[1D] ${f.name}` })),
      ...r4h.factors.map((f) => ({ ...f, name: `[4H] ${f.name}` })),
      ...r1h.factors.map((f) => ({ ...f, name: `[1H] ${f.name}` }))
    ]
  };
}
