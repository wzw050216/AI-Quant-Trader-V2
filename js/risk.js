export function calculateATRPositionSize({ equity, riskPct, price, atr, atrMult = 2.0 }) {
  if (!equity || !price || !atr) return null;
  const riskAmount = equity * (riskPct / 100);
  const stopDistance = atr * atrMult;
  const stopPct = stopDistance / price;
  const recommendedNotional = riskAmount / stopPct;
  const recommendedQty = recommendedNotional / price;

  return {
    riskAmount,
    stopDistance,
    stopPct: stopPct * 100,
    recommendedNotional,
    recommendedQty
  };
}

export function generateLeverageStressTable(mmr = 0.005) {
  const levels = [1, 2, 3, 5, 8, 10, 15, 20];
  return levels.map((lev) => {
    const liqMove = Math.max(0, (1 / lev - mmr) * 100);
    let rating = '低风险';
    if (lev >= 15) rating = '极高危 (插针秒爆)';
    else if (lev >= 8) rating = '高风险';
    else if (lev >= 5) rating = '中等风险';
    return {
      leverage: `${lev}x`,
      longDropPct: `-${liqMove.toFixed(2)}%`,
      shortPumpPct: `+${liqMove.toFixed(2)}%`,
      rating
    };
  });
}

export function computeDrawdownAndStreak(equityCurve, trades = []) {
  let peak = -Infinity;
  let maxDD = 0;
  for (const pt of equityCurve) {
    if (pt > peak) peak = pt;
    const dd = peak > 0 ? ((peak - pt) / peak) * 100 : 0;
    if (dd > maxDD) maxDD = dd;
  }
  let maxLoseStreak = 0, curStreak = 0;
  for (const t of trades) {
    if (t.pnl < 0) {
      curStreak++;
      if (curStreak > maxLoseStreak) maxLoseStreak = curStreak;
    } else {
      curStreak = 0;
    }
  }
  return { maxDrawdownPct: maxDD, maxLoseStreak };
}
