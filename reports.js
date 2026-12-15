import { dbPut, dbGetAll } from './storage.js';

export async function generateDailyReport({ symbol, price, changePct, signalResult, indicators }) {
  const today = new Date().toISOString().slice(0, 10);
  const allReports = await dbGetAll('reports');
  const prevReport = allReports
    .filter((r) => r.symbol === symbol && r.date < today)
    .sort((a, b) => b.date.localeCompare(a.date))[0];

  const lastIdx = indicators.rsi14.length - 1;
  const rsi = indicators.rsi14[lastIdx]?.toFixed(1) || '--';
  const adx = indicators.adx14[lastIdx]?.toFixed(1) || '--';
  const atr = indicators.atr14[lastIdx]?.toFixed(2) || '--';
  const hv = indicators.hv20[lastIdx]?.toFixed(1) || '--';

  const scoreDiffText = prevReport
    ? `较前日 (${prevReport.date}) 评分 ${prevReport.compositeScore} 变化 ${signalResult.composite - prevReport.compositeScore >= 0 ? '+' : ''}${signalResult.composite - prevReport.compositeScore}`
    : '暂无前日历史基线（今日为首次归档）';

  const summaryText = [
    `【AI-Quant-Trader 每日量化研究简报】`,
    `日期: ${today} | 标的: ${symbol} 永续合约`,
    `最新价格: ${price} (${changePct >= 0 ? '+' : ''}${changePct.toFixed(2)}%)`,
    `----------------------------------------`,
    `1. 多周期共振评分: ${signalResult.composite} 分 (${signalResult.action})`,
    `   对比追踪: ${scoreDiffText}`,
    `2. 市场波动与体制: ${signalResult.regime}`,
    `   RSI(14)=${rsi} | ADX(14)=${adx} | ATR(14)=${atr} | HV(20)=${hv}%`,
    `3. 核心驱动因子:`,
    ...signalResult.factors.slice(0, 5).map((f) => `   • ${f.name} (${f.impact})`),
    `----------------------------------------`,
    `风控提示: 建议单笔风险控制在总权益 1%~2%，避免高倍杠杆硬扛插针。`
  ].join('\n');

  const record = {
    id: `${symbol}_${today}`,
    date: today,
    symbol,
    price,
    changePct,
    compositeScore: signalResult.composite,
    action: signalResult.action,
    regime: signalResult.regime,
    metrics: { rsi, adx, atr, hv },
    summaryText,
    createdAt: Date.now()
  };

  await dbPut('reports', record);
  return record;
}
