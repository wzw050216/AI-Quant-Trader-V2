import { computeAllIndicators } from './indicators.js';
import { computeDrawdownAndStreak } from './risk.js';

/**
 * 时间顺序回测：第 i 根已收盘 K 线生成信号，第 i+1 根开盘成交。
 * 默认 1x、50% 可用现金作为保证金；不模拟资金费率、强平或盘中止盈止损。
 */
export function runStrictBacktest(candles, {
  initialCapital = 10000,
  feePct = 0.06,
  slippagePct = 0.03,
  leverage = 1,
  allocationPct = 50
} = {}) {
  if (!Array.isArray(candles) || candles.length < 220) {
    throw new Error('有效K线不足，至少需要220根K线进行指标预热');
  }
  const valid = candles.every((c) => [c.open, c.high, c.low, c.close].every((v) => Number.isFinite(Number(v)) && Number(v) > 0));
  if (!valid) throw new Error('K线数据包含无效价格，无法回测');
  if (!(initialCapital > 0) || !(feePct >= 0) || !(slippagePct >= 0) || !(leverage >= 1) || !(allocationPct > 0 && allocationPct <= 100)) {
    throw new Error('回测参数无效');
  }

  const feeRate = feePct / 100;
  const slippageRate = slippagePct / 100;
  const ind = computeAllIndicators(candles);
  let cash = initialCapital;
  let position = null;
  const equityCurve = [initialCapital];
  const trades = [];

  function closePosition(rawPrice, time, reason) {
    const adverseExit = position.side === 'LONG' ? rawPrice * (1 - slippageRate) : rawPrice * (1 + slippageRate);
    const gross = position.side === 'LONG'
      ? (adverseExit - position.entryPrice) * position.qty
      : (position.entryPrice - adverseExit) * position.qty;
    const exitFee = adverseExit * position.qty * feeRate;
    const closeNet = gross - exitFee;
    cash += Math.max(0, position.margin + closeNet);
    trades.push({
      side: position.side,
      entry: position.entryPrice,
      exit: adverseExit,
      qty: position.qty,
      grossPnl: gross,
      openFee: position.openFee,
      closeFee: exitFee,
      pnl: Math.max(-position.margin - position.openFee, gross - position.openFee - exitFee),
      reason,
      exitTime: time
    });
    position = null;
  }

  for (let i = 200; i < candles.length - 1; i++) {
    const e20 = ind.ema20[i];
    const e50 = ind.ema50[i];
    const rsi = ind.rsi14[i];
    const hist = ind.macd.hist[i];
    if ([e20, e50, rsi, hist].some((v) => v === null || !Number.isFinite(v))) continue;

    const closeI = candles[i].close;
    const longSignal = closeI > e20 && e20 > e50 && hist > 0 && rsi > 52 && rsi < 74;
    const shortSignal = closeI < e20 && e20 < e50 && hist < 0 && rsi < 48 && rsi > 26;
    const next = candles[i + 1];
    const nextOpen = next.open;

    if (position) {
      const shouldExitLong = position.side === 'LONG' && !longSignal;
      const shouldExitShort = position.side === 'SHORT' && !shortSignal;
      if (shouldExitLong || shouldExitShort) closePosition(nextOpen, next.time, '信号失效');
    }

    if (!position && (longSignal || shortSignal) && cash > 1) {
      const side = longSignal ? 'LONG' : 'SHORT';
      const margin = cash * (allocationPct / 100);
      const notional = margin * leverage;
      const entryPrice = side === 'LONG' ? nextOpen * (1 + slippageRate) : nextOpen * (1 - slippageRate);
      const qty = notional / entryPrice;
      const openFee = notional * feeRate;
      if (margin + openFee <= cash) {
        cash -= margin + openFee;
        position = { side, entryPrice, qty, margin, openFee };
      }
    }

    const markClose = next.close;
    let floating = 0;
    if (position) {
      floating = position.side === 'LONG'
        ? (markClose - position.entryPrice) * position.qty
        : (position.entryPrice - markClose) * position.qty;
    }
    equityCurve.push(cash + (position ? position.margin + floating : 0));
  }

  // 样本结束时按最后一根收盘价强制平仓，避免把未实现盈亏遗漏在最终净值中。
  if (position) {
    const last = candles[candles.length - 1];
    closePosition(last.close, last.time, '样本结束强制平仓');
    equityCurve.push(cash);
  }

  const finalEquity = equityCurve[equityCurve.length - 1];
  const totalReturnPct = ((finalEquity - initialCapital) / initialCapital) * 100;
  const wins = trades.filter((t) => t.pnl > 0).length;
  const winRate = trades.length ? (wins / trades.length) * 100 : 0;
  const { maxDrawdownPct, maxLoseStreak } = computeDrawdownAndStreak(equityCurve, trades);

  return {
    initialCapital,
    finalEquity,
    totalReturnPct,
    tradeCount: trades.length,
    winRate,
    maxDrawdownPct,
    maxLoseStreak,
    equityCurve,
    trades,
    assumptions: {
      leverage,
      allocationPct,
      feePct,
      slippagePct,
      funding: '未模拟：缺少逐时段历史资金费率数据',
      intrabarStops: '未模拟：当前策略仅按收盘信号、下一根开盘成交',
      liquidation: '未模拟：不计算交易所强平价格'
    }
  };
}
