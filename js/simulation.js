import { getConfig, dbGet, dbPut } from './storage.js';

const ACCOUNT_ID = 'sim_account_main';
const FEE_RATE = 0.0005; // 单边手续费假设：0.05%
const SLIPPAGE_RATE = 0.0003; // 单边滑点假设：0.03%
const FUNDING_INTERVAL_MS = 8 * 60 * 60 * 1000;
const ASSUMED_FUNDING_RATE = 0.0001; // 估算值，不代表交易所实时/历史费率

function finitePositive(value, name) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${name}必须是大于0的有效数字`);
  return n;
}

export async function getSimAccount() {
  const existing = await dbGet('orders', ACCOUNT_ID);
  if (existing) {
    // 兼容旧版本账户结构
    existing.positions ||= [];
    existing.history ||= [];
    existing.totalFundingPaid ||= 0;
    return existing;
  }
  const initCap = finitePositive(getConfig().initialCapital || 10000, '初始资金');
  const fresh = {
    id: ACCOUNT_ID,
    balance: initCap,
    positions: [],
    history: [],
    totalFundingPaid: 0,
    createdAt: Date.now(),
    version: 2
  };
  await dbPut('orders', fresh);
  return fresh;
}

export async function openSimPosition({ symbol, side, price, margin, leverage, slPct = 0, tpPct = 0 }) {
  const acc = await getSimAccount();
  price = finitePositive(price, '开仓价格');
  margin = finitePositive(margin, '保证金');
  leverage = finitePositive(leverage, '杠杆倍数');
  if (!['LONG', 'SHORT'].includes(side)) throw new Error('方向参数无效');
  if (!symbol || typeof symbol !== 'string') throw new Error('交易对无效');
  if (margin > acc.balance) throw new Error('可用余额不足');
  if (acc.positions.some((p) => p.symbol === symbol && p.side === side)) {
    throw new Error('同一交易对同一方向已有模拟持仓');
  }

  const execPrice = side === 'LONG' ? price * (1 + SLIPPAGE_RATE) : price * (1 - SLIPPAGE_RATE);
  const notional = margin * leverage;
  const qty = notional / execPrice;
  const openFee = notional * FEE_RATE;
  if (margin + openFee > acc.balance) throw new Error('保证金加开仓手续费超过可用余额');

  const sl = Math.max(0, Number(slPct) || 0);
  const tp = Math.max(0, Number(tpPct) || 0);
  const slPrice = sl > 0 ? (side === 'LONG' ? execPrice * (1 - sl / 100) : execPrice * (1 + sl / 100)) : null;
  const tpPrice = tp > 0 ? (side === 'LONG' ? execPrice * (1 + tp / 100) : execPrice * (1 - tp / 100)) : null;

  acc.balance -= margin + openFee;
  acc.positions.push({
    posId: `POS_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    symbol, side, entryPrice: execPrice, margin, leverage, notional, qty,
    openFee, slPrice, tpPrice, openedAt: Date.now(),
    lastFundingAt: Math.floor(Date.now() / FUNDING_INTERVAL_MS) * FUNDING_INTERVAL_MS,
    assumedFundingRate: ASSUMED_FUNDING_RATE
  });
  await dbPut('orders', acc);
  return acc;
}

export async function closeSimPosition(posId, currentPrice, reason = 'MANUAL') {
  const acc = await getSimAccount();
  const idx = acc.positions.findIndex((p) => p.posId === posId);
  if (idx === -1) return acc;
  currentPrice = finitePositive(currentPrice, '平仓价格');

  const pos = acc.positions[idx];
  const exitPrice = pos.side === 'LONG' ? currentPrice * (1 - SLIPPAGE_RATE) : currentPrice * (1 + SLIPPAGE_RATE);
  const qty = Number(pos.qty) || (pos.notional / pos.entryPrice);
  const grossPnl = pos.side === 'LONG'
    ? (exitPrice - pos.entryPrice) * qty
    : (pos.entryPrice - exitPrice) * qty;
  const exitNotional = exitPrice * qty;
  const closeFee = exitNotional * FEE_RATE;
  const realizedAfterCloseFee = grossPnl - closeFee;
  // 逐仓模拟：亏损最多消耗该仓位剩余保证金，不制造负的账户余额。
  const returnedCollateral = Math.max(0, pos.margin + realizedAfterCloseFee);
  const marginCapped = pos.margin + realizedAfterCloseFee < 0;
  acc.balance += returnedCollateral;
  acc.positions.splice(idx, 1);
  acc.history.unshift({
    ...pos,
    exitPrice,
    grossPnl,
    openFee: Number(pos.openFee) || 0,
    closeFee,
    netPnl: Math.max(-pos.margin - (Number(pos.openFee) || 0), grossPnl - (Number(pos.openFee) || 0) - closeFee),
    reason,
    marginCapped,
    closedAt: Date.now()
  });
  acc.history = acc.history.slice(0, 100);
  await dbPut('orders', acc);
  return acc;
}

export async function markToMarketAndCheckTriggers(symbol, markPrice) {
  markPrice = finitePositive(markPrice, '标记价格');
  let acc = await getSimAccount();
  const now = Date.now();
  let fundingChanged = false;

  for (const p of acc.positions) {
    if (p.symbol !== symbol) continue;
    const lastBoundary = Number(p.lastFundingAt) || Math.floor((p.openedAt || now) / FUNDING_INTERVAL_MS) * FUNDING_INTERVAL_MS;
    const currentBoundary = Math.floor(now / FUNDING_INTERVAL_MS) * FUNDING_INTERVAL_MS;
    const intervals = Math.max(0, Math.floor((currentBoundary - lastBoundary) / FUNDING_INTERVAL_MS));
    if (intervals > 0) {
      const rate = Number.isFinite(Number(p.assumedFundingRate)) ? Number(p.assumedFundingRate) : ASSUMED_FUNDING_RATE;
      const fundingPerInterval = (Number(p.qty) || p.notional / p.entryPrice) * markPrice * rate;
      // 正资金费率：多头支付、空头收取；这是固定费率估算，并非实时交易所数据。
      const cashflow = (p.side === 'LONG' ? -1 : 1) * fundingPerInterval * intervals;
      acc.balance += cashflow;
      acc.totalFundingPaid -= cashflow;
      p.lastFundingAt = currentBoundary;
      fundingChanged = true;
    }
  }
  if (fundingChanged) await dbPut('orders', acc);

  const toClose = [];
  for (const p of acc.positions) {
    if (p.symbol !== symbol) continue;
    if (p.side === 'LONG') {
      if (p.slPrice && markPrice <= p.slPrice) toClose.push({ id: p.posId, reason: '止损触发' });
      else if (p.tpPrice && markPrice >= p.tpPrice) toClose.push({ id: p.posId, reason: '止盈触发' });
    } else {
      if (p.slPrice && markPrice >= p.slPrice) toClose.push({ id: p.posId, reason: '止损触发' });
      else if (p.tpPrice && markPrice <= p.tpPrice) toClose.push({ id: p.posId, reason: '止盈触发' });
    }
  }
  for (const item of toClose) acc = await closeSimPosition(item.id, markPrice, item.reason);
  return acc;
}
