/**
 * ============================================================
 * HYPERBOT QUANT ENGINE — quant.js
 * Pure Node.js Mathematics. Zero AI. Zero guessing.
 * ============================================================
 */

'use strict';

// ============================================================
// 📐 EMA — Exponential Moving Average
//    Rumus: EMA(t) = price(t) × k + EMA(t-1) × (1-k)
//    k = 2 / (period + 1)
// ============================================================
function calcEMA(closes, period) {
    if (closes.length < period) return null;
    const k = 2 / (period + 1);
    // Seed: SMA dari 'period' candle pertama
    let ema = closes.slice(0, period).reduce((a, b) => a + b, 0) / period;
    for (let i = period; i < closes.length; i++) {
        ema = closes[i] * k + ema * (1 - k);
    }
    return ema;
}

// ============================================================
// 📐 RSI — Relative Strength Index (Wilder's Smoothing)
//    period default: 14
// ============================================================
function calcRSI(closes, period = 14) {
    if (closes.length < period + 1) return null;

    let gains = 0, losses = 0;
    // Hitung rata-rata gain/loss awal
    for (let i = 1; i <= period; i++) {
        const diff = closes[i] - closes[i - 1];
        if (diff > 0) gains += diff;
        else losses += Math.abs(diff);
    }

    let avgGain = gains / period;
    let avgLoss = losses / period;

    // Wilder's smoothing untuk sisa candle
    for (let i = period + 1; i < closes.length; i++) {
        const diff = closes[i] - closes[i - 1];
        const gain = diff > 0 ? diff : 0;
        const loss = diff < 0 ? Math.abs(diff) : 0;
        avgGain = (avgGain * (period - 1) + gain) / period;
        avgLoss = (avgLoss * (period - 1) + loss) / period;
    }

    if (avgLoss === 0) return 100;
    const rs = avgGain / avgLoss;
    return 100 - (100 / (1 + rs));
}

// ============================================================
// 📐 ATR — Average True Range (Wilder's Smoothing)
//    True Range = max(H-L, |H-prevC|, |L-prevC|)
//    ATR = Wilder MA dari TR
// ============================================================
function calcATR(highs, lows, closes, period = 14) {
    if (highs.length < period + 1) return null;

    const trs = [];
    for (let i = 1; i < highs.length; i++) {
        const hl = highs[i] - lows[i];
        const hpc = Math.abs(highs[i] - closes[i - 1]);
        const lpc = Math.abs(lows[i] - closes[i - 1]);
        trs.push(Math.max(hl, hpc, lpc));
    }

    // Initial ATR = SMA dari period TR pertama
    let atr = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;

    // Wilder smoothing
    for (let i = period; i < trs.length; i++) {
        atr = (atr * (period - 1) + trs[i]) / period;
    }

    return atr;
}

// ============================================================
// 📐 BOLLINGER BANDS
//    Middle = SMA(period)
//    Upper  = SMA + multiplier × StdDev
//    Lower  = SMA - multiplier × StdDev
// ============================================================
function calcBollinger(closes, period = 20, multiplier = 2) {
    if (closes.length < period) return null;

    const slice = closes.slice(-period);
    const sma = slice.reduce((a, b) => a + b, 0) / period;
    const variance = slice.reduce((sum, v) => sum + Math.pow(v - sma, 2), 0) / period;
    const stdDev = Math.sqrt(variance);

    return {
        upper: sma + multiplier * stdDev,
        middle: sma,
        lower: sma - multiplier * stdDev,
        width: (multiplier * stdDev * 2) / sma  // normalized band width
    };
}

// ============================================================
// 🧠 ANALYZE SETUP — Gabungkan semua indikator
//    Input: array candle { o, h, l, c, v }
//    Output: { signal, strength, indicators }
//    signal: 'LONG' | 'SHORT' | 'NEUTRAL'
// ============================================================
function analyzeSetup(candles) {
    if (!candles || candles.length < 55) {
        return { signal: 'NEUTRAL', reason: 'Data candle tidak cukup' };
    }

    const closes = candles.map(c => parseFloat(c.c));
    const highs = candles.map(c => parseFloat(c.h));
    const lows = candles.map(c => parseFloat(c.l));

    const currentPrice = closes[closes.length - 1];

    // ── Hitung semua indikator ──────────────────────────────
    const ema9 = calcEMA(closes, 9);
    const ema21 = calcEMA(closes, 21);
    const rsi = calcRSI(closes, 14);
    const atr = calcATR(highs, lows, closes, 14);
    const bb = calcBollinger(closes, 20, 2);

    if (!ema9 || !ema21 || !rsi || !atr || !bb) {
        return { signal: 'NEUTRAL', reason: 'Kalkulasi indikator gagal' };
    }

    const emaGapPct = ((ema9 - ema21) / ema21) * 100;
    const bbPct = (currentPrice - bb.lower) / (bb.upper - bb.lower); // 0=lower, 1=upper
    const rsiStr = rsi.toFixed(1);
    const atpStr = atr.toFixed(4);

    const indicators = {
        currentPrice,
        ema9: ema9.toFixed(4),
        ema21: ema21.toFixed(4),
        emaGapPct: emaGapPct.toFixed(2),
        rsi: parseFloat(rsiStr),
        atr: parseFloat(atpStr),
        bb: {
            upper: bb.upper.toFixed(4),
            middle: bb.middle.toFixed(4),
            lower: bb.lower.toFixed(4),
            pct: (bbPct * 100).toFixed(1)   // % posisi harga dalam band
        },
        // Dynamic SL/TP dari ATR
        longSL: (currentPrice - 1.5 * atr).toFixed(4),
        longTP: (currentPrice + 3.0 * atr).toFixed(4),
        shortSL: (currentPrice + 1.5 * atr).toFixed(4),
        shortTP: (currentPrice - 3.0 * atr).toFixed(4),
        rrRatio: (3.0 / 1.5).toFixed(1)   // Risk-Reward: 2:1
    };

    // ── LOGIC GATE — Gerbang Matematika Ketat ──────────────
    let signal = 'NEUTRAL';
    let reason = '';
    let strength = 0;  // 0-100

    // LONG SETUP: Oversold statistically + trend mendukung
    if (currentPrice <= bb.lower && rsi < 35) {
        signal = 'LONG';
        reason = `Harga (${currentPrice}) ≤ BB_lower (${bb.lower.toFixed(4)}) + RSI=${rsiStr} oversold`;
        strength = Math.min(100, (35 - rsi) * 3 + (bb.lower - currentPrice) / atr * 30);
    }
    // LONG kuat: RSI ekstrem oversold
    else if (rsi < 25 && currentPrice < bb.middle) {
        signal = 'LONG';
        reason = `RSI=${rsiStr} ekstrem oversold + harga di bawah BB_middle`;
        strength = Math.min(100, (25 - rsi) * 4);
    }
    // SHORT SETUP: Overbought statistically + trend mendukung
    else if (currentPrice >= bb.upper && rsi > 65) {
        signal = 'SHORT';
        reason = `Harga (${currentPrice}) ≥ BB_upper (${bb.upper.toFixed(4)}) + RSI=${rsiStr} overbought`;
        strength = Math.min(100, (rsi - 65) * 3 + (currentPrice - bb.upper) / atr * 30);
    }
    // SHORT kuat: RSI ekstrem overbought
    else if (rsi > 75 && currentPrice > bb.middle) {
        signal = 'SHORT';
        reason = `RSI=${rsiStr} ekstrem overbought + harga di atas BB_middle`;
        strength = Math.min(100, (rsi - 75) * 4);
    }
    else {
        reason = `Sideways. RSI=${rsiStr}, BBpct=${(bbPct * 100).toFixed(1)}%. Tidak ada setup valid.`;
    }

    return { signal, reason, strength: Math.round(strength), indicators };
}

module.exports = { calcEMA, calcRSI, calcATR, calcBollinger, analyzeSetup };
