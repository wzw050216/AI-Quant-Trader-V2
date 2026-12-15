import { getConfig, saveConfig, dbClearAll } from './storage.js';
import { getMarketKlines, getMarketPrice } from './api.js';
import { computeAllIndicators } from './indicators.js';
import { evaluateMultiTimeframe } from './strategy.js';
import {
  getSimAccount,
  openSimPosition,
  closeSimPosition,
  markToMarketAndCheckTriggers
} from './simulation.js';
import { calculateATRPositionSize, generateLeverageStressTable } from './risk.js';
import { runStrictBacktest } from './backtest.js';
import { generateDailyReport } from './reports.js';

const state = {
  symbol: getConfig().symbol,
  timeframe: getConfig().timeframe,
  candles: [],
  indicators: null,
  latestReport: null,
  currentFeedIsSynthetic: false
};

// 注册 PWA Service Worker
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./service-worker.js').catch(() => {});
  });
}

function drawCandlestickChart(canvas, candles, indicators, { showEma, showBoll }) {
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  canvas.width = rect.width * dpr;
  canvas.height = rect.height * dpr;
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);

  const w = rect.width;
  const h = rect.height;
  ctx.fillStyle = '#131822';
  ctx.fillRect(0, 0, w, h);

  const visibleCount = Math.min(80, candles.length);
  const startIdx = candles.length - visibleCount;
  const slice = candles.slice(startIdx);
  if (!slice.length) return;

  let minP = Infinity, maxP = -Infinity;
  slice.forEach((c, idx) => {
    const gIdx = startIdx + idx;
    minP = Math.min(minP, c.low);
    maxP = Math.max(maxP, c.high);
    if (showBoll && indicators.boll.lower[gIdx]) {
      minP = Math.min(minP, indicators.boll.lower[gIdx]);
      maxP = Math.max(maxP, indicators.boll.upper[gIdx]);
    }
  });
  const pad = (maxP - minP) * 0.08 || 1;
  minP -= pad; maxP += pad;

  const toY = (p) => h - 22 - ((p - minP) / (maxP - minP)) * (h - 38);
  const stepX = (w - 16) / visibleCount;

  // 网格线
  ctx.strokeStyle = '#1e2636';
  ctx.lineWidth = 1;
  for (let g = 1; g <= 4; g++) {
    const y = (h / 5) * g;
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
  }

  // K线实体与影线
  slice.forEach((c, i) => {
    const x = 8 + i * stepX + stepX * 0.5;
    const isUp = c.close >= c.open;
    ctx.strokeStyle = isUp ? '#0ecb81' : '#f6465d';
    ctx.fillStyle = isUp ? '#0ecb81' : '#f6465d';
    ctx.beginPath();
    ctx.moveTo(x, toY(c.high));
    ctx.lineTo(x, toY(c.low));
    ctx.stroke();

    const bodyTop = toY(Math.max(c.open, c.close));
    const bodyH = Math.max(1.5, Math.abs(toY(c.open) - toY(c.close)));
    const bw = Math.max(2, stepX * 0.64);
    ctx.fillRect(x - bw / 2, bodyTop, bw, bodyH);
  });

  const drawLine = (arr, color) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    let started = false;
    for (let i = 0; i < visibleCount; i++) {
      const val = arr[startIdx + i];
      if (val === null) continue;
      const x = 8 + i * stepX + stepX * 0.5;
      const y = toY(val);
      if (!started) { ctx.moveTo(x, y); started = true; }
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  };

  if (showEma) {
    drawLine(indicators.ema20, '#f0b90b');
    drawLine(indicators.ema50, '#00d4aa');
  }
  if (showBoll) {
    drawLine(indicators.boll.upper, 'rgba(130, 170, 255, 0.7)');
    drawLine(indicators.boll.lower, 'rgba(130, 170, 255, 0.7)');
  }
}

function drawEquityCurve(canvas, curve) {
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  canvas.width = rect.width * dpr;
  canvas.height = rect.height * dpr;
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);

  const w = rect.width, h = rect.height;
  ctx.fillStyle = '#131822';
  ctx.fillRect(0, 0, w, h);
  if (!curve || curve.length < 2) return;

  const minV = Math.min(...curve);
  const maxV = Math.max(...curve);
  const span = maxV - minV || 1;
  const toX = (i) => 10 + (i / (curve.length - 1)) * (w - 20);
  const toY = (v) => h - 14 - ((v - minV) / span) * (h - 28);

  ctx.strokeStyle = '#00d4aa';
  ctx.lineWidth = 2;
  ctx.beginPath();
  curve.forEach((v, i) => {
    if (i === 0) ctx.moveTo(toX(i), toY(v));
    else ctx.lineTo(toX(i), toY(v));
  });
  ctx.stroke();
}

async function refreshAllData() {
  const dot = document.getElementById('api-status-dot');
  const srcTag = document.getElementById('source-tag');

  const [mainFeed, feed1d, feed4h, feed1h, liveQuote] = await Promise.all([
  getMarketKlines(state.symbol, state.timeframe, 250),
  getMarketKlines(state.symbol, '1d', 220),
  getMarketKlines(state.symbol, '4h', 220),
  getMarketKlines(state.symbol, '1h', 220),
  getMarketPrice(state.symbol)
]);
    getMarketKlines(state.symbol, state.timeframe, 250),
    getMarketKlines(state.symbol, '1d', 220),
    getMarketKlines(state.symbol, '4h', 220),
    getMarketKlines(state.symbol, '1h', 220)
  ]);

  state.candles = mainFeed.candles;
  state.currentFeedIsSynthetic = [mainFeed, feed1d, feed4h, feed1h].some((feed) => Boolean(feed.isSynthetic));
  if (!Array.isArray(state.candles) || state.candles.length < 20) {
    srcTag.textContent = '行情数据不足';
    dot.classList.add('offline');
    throw new Error('当前无法取得足够的有效K线，请检查网络后重试。');
  }
  state.indicators = computeAllIndicators(state.candles);

  srcTag.textContent = state.currentFeedIsSynthetic ? '数据源异常：含模拟行情' : mainFeed.source;
  dot.classList.toggle('offline', mainFeed.isFallback);

  const last = state.candles[state.candles.length - 1];
  const prev = state.candles[state.candles.length - 2] || last;
  const changePct = ((last.close - prev.close) / prev.close) * 100;
const currentPrice = liveQuote.price ?? last.close;
  const priceEl = document.getElementById('live-price');
  const chgEl = document.getElementById('live-change');
  priceEl.textContent = currentPrice.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  chgEl.textContent = `${changePct >= 0 ? '+' : ''}${changePct.toFixed(2)}%`;
  chgEl.className = `price-sub ${changePct >= 0 ? 'up' : 'down'}`;

  // 渲染 K 线图与指标条
  drawCandlestickChart(document.getElementById('kline-canvas'), state.candles, state.indicators, {
    showEma: document.getElementById('chk-ema').checked,
    showBoll: document.getElementById('chk-boll').checked
  });

  const idx = state.candles.length - 1;
  document.getElementById('ind-rsi').textContent = state.indicators.rsi14[idx]?.toFixed(1) || '--';
  document.getElementById('ind-adx').textContent = state.indicators.adx14[idx]?.toFixed(1) || '--';
  document.getElementById('ind-atr').textContent = state.indicators.atr14[idx]?.toFixed(2) || '--';
  document.getElementById('ind-hv').textContent = state.indicators.hv20[idx] ? `${state.indicators.hv20[idx].toFixed(1)}%` : '--';
 // 多周期信号
  const sig = evaluateMultiTimeframe({
    candles1d: feed1d.candles,
    candles4h: feed4h.candles,
    candles1h: feed1h.candles
  });
  document.getElementById('composite-score').textContent = sig.composite;
  document.getElementById('signal-verdict').textContent = sig.action;
  document.getElementById('signal-regime').textContent = `市场体制: ${sig.regime}`;

  document.getElementById('tf-breakdown').innerHTML = sig.breakdown
    .map((b) => `<div class="list-item"><span>${b.tf}</span><b>${b.score > 0 ? '+' : ''}${b.score} 分</b></div>`)
    .join('');

  document.getElementById('factor-details').innerHTML = sig.factors
    .map((f) => `<div class="list-item"><span>${f.name}</span><b>${f.impact}</b></div>`)
    .join('');

  // 更新模拟盘与自动止盈止损检查
  const acc = await markToMarketAndCheckTriggers(state.symbol, currentPrice);
  renderSimAccount(acc, currentPrice);

  // 更新 ATR 仓位建议
  const atrVal = state.indicators.atr14[idx];
  const sizing = calculateATRPositionSize({
    equity: acc.balance,
    riskPct: parseFloat(document.getElementById('risk-pct').value) || 1.5,
    price: currentPrice,
    atr: atrVal,
    atrMult: parseFloat(document.getElementById('risk-atr-mult').value) || 2.0
  });
  if (sizing) {
    document.getElementById('atr-sizing-output').innerHTML = `
      建议名义仓位: <b>${sizing.recommendedNotional.toFixed(2)} USDT</b> (${sizing.recommendedQty.toFixed(4)} ${state.symbol.replace('USDT', '')})<br/>
      ATR止损距离: <b>${sizing.stopDistance.toFixed(2)}</b> (${sizing.stopPct.toFixed(2)}%) | 单笔最大亏损额: <b>${sizing.riskAmount.toFixed(2)} USDT</b>
    `;
  }

  // 自动生成最新研报预览
  state.latestReport = await generateDailyReport({
    symbol: state.symbol,
    price: currentPrice,
    changePct,
    signalResult: sig,
    indicators: state.indicators
  });
  document.getElementById('report-content').textContent = state.latestReport.summaryText;
}
let livePriceTimer = null;
let isRefreshingLivePrice = false;

async function refreshLivePrice() {
  if (isRefreshingLivePrice) return;
  isRefreshingLivePrice = true;

  try {
    const quote = await getMarketPrice(state.symbol);
    if (!Number.isFinite(quote.price)) return;

    const priceEl = document.getElementById('live-price');
    priceEl.textContent = quote.price.toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });

    const acc = await markToMarketAndCheckTriggers(state.symbol, quote.price);
    renderSimAccount(acc, quote.price);
  } catch (err) {
    console.warn('[LivePrice] refresh failed:', err);
  } finally {
    isRefreshingLivePrice = false;
  }
}
function renderSimAccount(acc, markPrice) {
  let usedMargin = 0;
  let upnl = 0;
  acc.positions.forEach((p) => {
    usedMargin += p.margin;
    if (p.symbol === state.symbol) {
      const diffPct = p.side === 'LONG' ? (markPrice - p.entryPrice) / p.entryPrice : (p.entryPrice - markPrice) / p.entryPrice;
      upnl += p.notional * diffPct;
    }
  });
  const equity = acc.balance + usedMargin + upnl;
  document.getElementById('sim-equity').textContent = equity.toFixed(2);
  document.getElementById('sim-balance').textContent = acc.balance.toFixed(2);
  const upnlEl = document.getElementById('sim-upnl');
  upnlEl.textContent = `${upnl >= 0 ? '+' : ''}${upnl.toFixed(2)}`;
  upnlEl.className = upnl >= 0 ? 'up' : 'down';
  const netFunding = Number(acc.totalFundingPaid) || 0;
  document.getElementById('sim-funding').textContent = `${netFunding > 0 ? '-' : netFunding < 0 ? '+' : ''}${Math.abs(netFunding).toFixed(2)}`;

  const listEl = document.getElementById('positions-list');
  if (!acc.positions.length && !acc.history.length) {
    listEl.innerHTML = '<div class="muted">暂无持仓与成交记录</div>';
    return;
  }
  const posHtml = acc.positions
    .map(
      (p) => `
      <div class="list-item">
        <div>
          <b class="${p.side === 'LONG' ? 'up' : 'down'}">${p.symbol} ${p.side} ${p.leverage}x</b><br/>
          <span class="muted">开仓: ${p.entryPrice.toFixed(2)} | 保证金: ${p.margin}</span>
        </div>
        <button class="btn btn-sm btn-close-pos" data-id="${p.posId}">市价平仓</button>
      </div>`
    )
    .join('');

  const histHtml = acc.history
    .slice(0, 5)
    .map(
      (h) => `
      <div class="list-item">
        <span>[已平] ${h.symbol} ${h.side} (${h.reason})</span>
        <b class="${h.netPnl >= 0 ? 'up' : 'down'}">${h.netPnl >= 0 ? '+' : ''}${h.netPnl.toFixed(2)}</b>
      </div>`
    )
    .join('');

  listEl.innerHTML = posHtml + histHtml;
  listEl.querySelectorAll('.btn-close-pos').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const lastPrice = state.candles[state.candles.length - 1].close;
      const updated = await closeSimPosition(btn.dataset.id, lastPrice, '手动平仓');
      renderSimAccount(updated, lastPrice);
    });
  });
}

function initEvents() {
  // 底部 7 栏切换
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.nav-item').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById(btn.dataset.target).classList.add('active');
      if (btn.dataset.target === 'view-chart' && state.candles.length) {
        drawCandlestickChart(docu
 ment.getElementById('kline-canvas'), state.candles, state.indicators, {
          showEma: document.getElementById('chk-ema').checked,
          showBoll: document.getElementById('chk-boll').checked
        });
      }
    });
  });

  // 交易对与周期切换
  const symSelect = document.getElementById('symbol-select');
  symSelect.value = state.symbol;
  symSelect.addEventListener('change', () => {
    state.symbol = symSelect.value;
    saveConfig({ symbol: state.symbol });
    refreshAllData();
  });

  document.querySelectorAll('.tf-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tf === state.timeframe);
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tf-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.timeframe = btn.dataset.tf;
      saveConfig({ timeframe: state.timeframe });
      refreshAllData();
    });
  });

  ['chk-ema', 'chk-boll'].forEach((id) => {
    document.getElementById(id).addEventListener('change', () => {
      if (state.candles.length) {
        drawCandlestickChart(document.getElementById('kline-canvas'), state.candles, state.indicators, {
          showEma: document.getElementById('chk-ema').checked,
          showBoll: document.getElementById('chk-boll').checked
        });
      }
    });
  });

  document.getElementById('btn-refresh').addEventListener('click', refreshAllData);

  // 模拟开仓
  const levInput = document.getElementById('trade-leverage');
  levInput.addEventListener('input', () => {
    document.getElementById('lev-val').textContent = levInput.value;
  });

  const handleOpen = async (side) => {
    try {
      if (state.currentFeedIsSynthetic) throw new Error('当前使用的是模拟行情，已禁止开仓。请恢复真实交易所公开行情后再进行模拟。');
      if (!state.candles.length) throw new Error('行情尚未加载完成。');
      const lastPrice = state.candles[state.candles.length - 1].close;
      const acc = await openSimPosition({
        symbol: state.symbol,
        side,
        price: lastPrice,
        margin: parseFloat(document.getElementById('trade-margin').value),
        leverage: parseInt(levInput.value, 10),
        slPct: parseFloat(document.getElementById('trade-sl-pct').value) || 0,
        tpPct: parseFloat(document.getElementById('trade-tp-pct').value) || 0
      });
      renderSimAccount(acc, lastPrice);
    } catch (e) {
      alert(e.message);
    }
  };
  document.getElementById('btn-open-long').addEventListener('click', () => handleOpen('LONG'));
  document.getElementById('btn-open-short').addEventListener('click', () => handleOpen('SHORT'));

  // 填充压力测试表
  const stressBody = document.querySelector('#stress-table tbody');
  stressBody.innerHTML = generateLeverageStressTable()
    .map(
      (r) =>
        `<tr><td><b>${r.leverage}</b></td><td class="down">${r.longDropPct}</td><td class="up">${r.shortPumpPct}</td><td>${r.rating}</td></tr>`
    )
    .join('');

  // 运行严格顺序回测
  document.getElementById('btn-run-bt').addEventListener('click', async () => {
    const tf = document.getElementById('bt-tf').value;
    const feePct = parseFloat(document.getElementById('bt-fee').value) || 0.06;
    try {
    const feed = await getMarketKlines(state.symbol, tf, 400);
    if (feed.isSynthetic) throw new Error('当前只有模拟行情，不能用于历史回测。请检查网络或数据源。');
    const res = runStrictBacktest(feed.candles, {
      initialCapital: getConfig().initialCapital,
      feePct
    });
    drawEquityCurve(document.getElementById('equity-canvas'), res.equityCurve);
    document.getElementById('bt-metrics').innerHTML = `
      <div><span class="muted">最终净值</span><b>${res.finalEquity.toFixed(2)}</b></div>
      <div><span class="muted">累计收益率</span><b class="${res.totalReturnPct >= 0 ? 'up' : 'down'}">${res.totalReturnPct.toFixed(2)}%</b></div>
      <div><span class="muted">胜率 / 交易次数</span><b>${res.winRate.toFixed(1)}% (${res.tradeCount}笔)</b></div>
      <div><span class="muted">最大回撤 / 连亏</span><b>${res.maxDrawdownPct.toFixed(2)}% / ${res.maxLoseStreak}次</b></div>
      <div class="muted" style="grid-column:1/-1">回测假设：${res.assumptions.leverage}x、保证金占用${res.assumptions.allocationPct}%、手续费${res.assumptions.feePct}%、滑点${res.assumptions.slippagePct}%。${res.assumptions.funding}；${res.assumptions.intrabarStops}。</div>
    `;
    } catch (e) { alert(e.message); }
  });

  // 研报导出 JSON
  document.getElementById('btn-gen-report').addEventListener('click', refreshAllData);
  document.getElementById('btn-export-report').addEventListener('click', () => {
    if (!state.latestReport) return;
    const blob = new Blob([JSON.stringify(state.latestReport, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `QuantReport_${state.latestReport.symbol}_${state.latestReport.date}.json`;
    a.click();
  });

  // 设置保存与重置
  const cfg = getConfig();
  document.getElementById('cfg-primary-source').value = cfg.primarySource;
  document.getElementById('cfg-init-capital').value = cfg.initialCapital;

  document.getElementById('btn-save-cfg').addEventListener('click', () => {
    saveConfig({
      primarySource: document.getElementById('cfg-primary-source').value,
      initialCapital: parseFloat(document.getElementById('cfg-init-capital').value) || 10000
    });
    alert('配置已保存');
    refreshAllData();
  });

  document.getElementById('btn-reset-db').addEventListener('click', async () => {
    await dbClearAll();
    alert('本地 IndexedDB 模拟盘与缓存已重置');
    refreshAllData();
  });

  window.addEventListener('resize', () => {
    if (state.candles.length) {
      drawCandlestickChart(document.getElementById('kline-canvas'), state.candles, state.indicators, {
        showEma: document.getElementById('chk-ema').checked,
        showBoll: document.getElementById('chk-boll').checked
      });
    }
  });
}

initEvents();
refreshAllData();

if (livePriceTimer) clearInterval(livePriceTimer);
livePriceTimer = setInterval(refreshLivePrice, 30000);
