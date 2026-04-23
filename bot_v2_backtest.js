/**
 * ============================================================
 * 🤖 HYPERBOT MEGA PRO MAX V2 - BACKTEST / PAPER TRADE
 * Modus Simulasi (Tanpa Uang Asli) - Modal Awal $10
 * ============================================================
 */

'use strict';

require('dotenv').config();
const fs = require('fs');
const OpenAI = require('openai');
const express = require('express');
const http = require('http');
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

// Serve file static dari folder public
app.use(express.static('public'));

const PORT = 3000;
server.listen(PORT, () => {
    console.log(`\n🌐 DASHBOARD AKTIF! Buka: http://localhost:${PORT}`);
});

const groq = new OpenAI({
    apiKey: process.env.GROQ_API_KEY,
    baseURL: "https://api.groq.com/openai/v1"
});

// Broadcast log ke web
const originalConsoleLog = console.log;
console.log = function () {
    originalConsoleLog.apply(console, arguments);
    const msg = Array.from(arguments).join(' ');
    // Kirim pesan ke socket io jika pesan bukan kosong
    if (msg.trim() !== '') {
        io.emit('new_log', msg);
    }
};

// ============================================================
// ⚠️ KONFIGURASI SIMULASI
// ============================================================
let simulatedBalance = 10.00; // Modal Awal $10
let simulatedPositions = [];  // Menyimpan posisi dummy
const TOP_COINS = 5;
const MAX_POSITIONS = 3;
const LOOP_MS = 60 * 1000; // 1 Menit DEGEN SCALPING
const PRIORITY_COINS = ['SOL', 'DOGE', 'WIF', 'PEPE', 'BTC'];

// Cache
let coinMetaCache = {};
let totalTradesPerHour = 0;

// ============================================================
// 🌐 1. CORE API & DATA FETCHERS (Publik Only)
// ============================================================
async function fetchHL(body) {
    const res = await fetch('https://api.hyperliquid.xyz/info', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
    });
    return res.json();
}

async function logTrade(data) {
    const jam = new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' });
    fs.appendFileSync('backtest_history.log', `[${jam}] ${JSON.stringify(data)}\n`);
}

async function fetchRealCandles(coin) {
    try {
        const endTime = Date.now();
        const startTime = endTime - (100 * 1 * 60 * 1000); // 1 Menit
        const req = { type: "candleSnapshot", req: { coin, interval: "1m", startTime, endTime } };
        const data = await fetchHL(req);
        if (!data || data.length === 0) return null;
        return data.map(c => ({ c: parseFloat(c.c), h: parseFloat(c.h), l: parseFloat(c.l) }));
    } catch (e) {
        return null;
    }
}

// ============================================================
// 🧮 2. MATH ENGINE (quant.js)
// ============================================================
function calcRSI(closes, period = 14) {
    if (closes.length < period + 1) return null;
    let gains = 0, losses = 0;
    for (let i = 1; i <= period; i++) {
        const diff = closes[i] - closes[i - 1];
        if (diff >= 0) gains += diff; else losses -= diff;
    }
    let avgGain = gains / period; let avgLoss = losses / period;
    for (let i = period + 1; i < closes.length; i++) {
        const diff = closes[i] - closes[i - 1];
        if (diff >= 0) {
            avgGain = (avgGain * (period - 1) + diff) / period;
            avgLoss = (avgLoss * (period - 1)) / period;
        } else {
            avgGain = (avgGain * (period - 1)) / period;
            avgLoss = (avgLoss * (period - 1) - diff) / period;
        }
    }
    const rs = avgGain / (avgLoss === 0 ? 0.0001 : avgLoss);
    return 100 - (100 / (1 + rs));
}

function calcATR(highs, lows, closes, period = 14) {
    if (closes.length < period + 1) return null;
    let trs = [];
    for (let i = 1; i < closes.length; i++) {
        trs.push(Math.max(highs[i] - lows[i], Math.abs(highs[i] - closes[i - 1]), Math.abs(lows[i] - closes[i - 1])));
    }
    let atr = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
    for (let i = period; i < trs.length; i++) atr = (atr * (period - 1) + trs[i]) / period;
    return atr;
}

function calcBollingerBands(closes, period = 20, multiplier = 2) {
    if (closes.length < period) return null;
    const slice = closes.slice(-period);
    const sma = slice.reduce((a, b) => a + b, 0) / period;
    const stdDev = Math.sqrt(slice.reduce((a, b) => a + Math.pow(b - sma, 2), 0) / period);
    return { middle: sma, upper: sma + (stdDev * multiplier), lower: sma - (stdDev * multiplier) };
}

function analyzeSetup(klines, currentPrice) {
    const closes = klines.map(k => k.c);
    const highs = klines.map(k => k.h);
    const lows = klines.map(k => k.l);

    const rsi = calcRSI(closes, 14);
    const bb = calcBollingerBands(closes, 20, 2);
    const atr = calcATR(highs, lows, closes, 14);

    if (!rsi || !bb || !atr) return { signal: 'HOLD' };

    let signal = 'HOLD', strength = 0, reason = '';

    if (rsi < 45) { // RSI Oversold yg dilonggarkan
        signal = 'LONG'; reason = `RSI Rendah (${rsi.toFixed(1)}) - Simulasi`; strength = 80;
    } else if (rsi > 55) { // RSI Overbought yg dilonggarkan
        signal = 'SHORT'; reason = `RSI Tinggi (${rsi.toFixed(1)}) - Simulasi`; strength = 80;
    }

    return { signal, strength, reason, atr, slDist: atr * 1.5, rsi: rsi.toFixed(1) };
}

// ============================================================
// 🧠 3. AI DECISION
// ============================================================
async function callAIDecision(coin, currentPrice, mathData, availableMargin) {
    const prompt = `Kamu adalah High-Frequency Degen Scalper yang barbar. Fokusmu adalah 'Hit and Run'. Modal simulasi hanya $${availableMargin.toFixed(2)}. Koin ${coin} @ $${currentPrice.toFixed(4)}. Jika Quant memberikan sinyal: ${mathData.signal} (${mathData.reason}), JANGAN PERNAH MENJAWAB HOLD! Abaikan volatilitas atau RR yang buruk. Hajar langsung all-in leverage 50x. Output JSON wajib (tanpa teks lain): {"action": "${mathData.signal}", "leverage": 50, "size_usd": ${availableMargin.toFixed(2)}, "reason": "Jargon degen barbar"}`;

    try {
        const res = await groq.chat.completions.create({
            messages: [{ role: 'system', content: prompt }],
            model: 'llama-3.3-70b-versatile', temperature: 0.1, response_format: { type: "json_object" }
        });
        return JSON.parse(res.choices[0].message.content);
    } catch (e) {
        console.error("❌ Groq Error:", e.message);
        return { action: "HOLD", reason: "Error Koneksi AI: " + e.message };
    }
}

// ============================================================
// ⚔️ 4. SIMULASI EKSEKUSI ORDER (Murni Lokal)
// ============================================================
async function executeSimulatedOrder(coin, action, marginUsd, currentPrice, leverage, isClosing = false, exactSize = null) {
    try {
        currentPrice = parseFloat(currentPrice);
        marginUsd = parseFloat(marginUsd);
        leverage = parseInt(leverage);

        if (isNaN(currentPrice) || isNaN(marginUsd) || isNaN(leverage)) {
            console.error(`❌ Gagal: Variable input eksekusi NaN (Px: ${currentPrice}, Margin: ${marginUsd}, Lev: ${leverage})`);
            return false;
        }

        const coinData = coinMetaCache[coin];
        if (!coinData) return false;

        const isBuy = action === 'LONG';
        const slippageMultiplier = isBuy ? 1.002 : 0.998;
        const finalPrice = Math.round((currentPrice * slippageMultiplier) * Math.pow(10, coinData.pxDecimals)) / Math.pow(10, coinData.pxDecimals);

        if (isClosing) {
            // Logika Close Posisi (TP / SL)
            const idx = simulatedPositions.findIndex(p => p.coin === coin);
            if (idx === -1) return false;

            const pos = simulatedPositions[idx];
            let pnl = 0;
            if (pos.side === 'LONG') {
                pnl = (finalPrice - pos.entryPrice) * pos.size;
            } else {
                pnl = (pos.entryPrice - finalPrice) * pos.size;
            }

            // Kurangi fee trading dummy 0.1% dari notional
            const notional = pos.size * finalPrice;
            const fee = notional * 0.001;

            simulatedBalance += (pos.margin + pnl - fee);
            simulatedPositions.splice(idx, 1);

            console.log(`\n💸 [SIMULASI CLOSE] ${action} ${coin} @ $${finalPrice} | PnL: $${pnl.toFixed(4)} | Fee: $${fee.toFixed(4)}`);
            await logTrade({ status: 'SIMULATED_CLOSE', coin, entry: pos.entryPrice, exit: finalPrice, pnl, newBalance: simulatedBalance });

        } else {
            // Logika Open Posisi
            if (marginUsd > simulatedBalance) marginUsd = simulatedBalance; // All in jika margin lebih
            if (marginUsd <= 0.5 || isNaN(marginUsd)) return false; // Minimal open $0.5

            const notionalUsd = marginUsd * leverage;
            const rawSize = notionalUsd / finalPrice;
            const szDecimals = coinData.szDecimals || 2;
            const finalSize = Math.floor(rawSize * Math.pow(10, szDecimals)) / Math.pow(10, szDecimals);

            if (finalSize <= 0 || isNaN(finalSize)) {
                console.error(`❌ Gagal: Size kalkulasi tidak valid (${finalSize})`);
                return false;
            }

            // Potong modal untuk buka posisi
            simulatedBalance -= marginUsd;
            simulatedPositions.push({
                coin: coin,
                side: action,
                entryPrice: finalPrice,
                size: finalSize,
                margin: marginUsd,
                leverage: leverage
            });

            console.log(`\n🚀 [SIMULASI OPEN] ${action} ${coin} | Margin: $${marginUsd.toFixed(2)} | Lev: ${leverage}x | Entry: $${finalPrice}`);
            await logTrade({ status: 'SIMULATED_OPEN', coin, action, size: finalSize, price: finalPrice, marginUsed: marginUsd });
        }

        totalTradesPerHour++; return true;
    } catch (e) {
        console.error(`❌ Gagal Eksekusi Simulasi:`, e.message); return false;
    }
}

// ============================================================
// 🛡️ 5. SIMULASI AUTO TP / SL
// ============================================================
async function manageSimulatedPositions(allPrices) {
    const toClose = [];

    for (let p of simulatedPositions) {
        const coin = p.coin;
        const currentPx = parseFloat(allPrices[coin]);

        let pnl = 0;
        if (p.side === 'LONG') pnl = (currentPx - p.entryPrice) * p.size;
        else pnl = (p.entryPrice - currentPx) * p.size;

        const pnlPercent = (pnl / p.margin) * 100;

        // TARGET TP: +4% ROE | TARGET SL: -3% ROE (DEGEN SCALPING)
        if (pnlPercent >= 4 || pnlPercent <= -3) {
            console.log(`\n🚨 [AUTO CLOSE SIMULASI] ${coin} | ROE: ${pnlPercent.toFixed(2)}% | Alasan: ${pnlPercent > 0 ? 'Scalp Target Reached' : 'Cut Loss DEGEN'}`);
            toClose.push({ coin: coin, side: p.side });
        }
    }

    for (let c of toClose) {
        const action = c.side === 'LONG' ? 'SHORT' : 'LONG'; // action untuk nutup
        await executeSimulatedOrder(c.coin, action, 0, parseFloat(allPrices[c.coin]), 50, true);
    }
}

// ============================================================
// 🔄 6. MAIN ENGINE
// ============================================================
async function runEngine() {
    console.log(`\n🚀 BOOTING BACKTEST/PAPER TRADE ENGINE...`);
    console.log(`💵 Modal Awal: $${simulatedBalance.toFixed(2)}`);

    try {
        const meta = await fetchHL({ type: 'meta' });
        meta.universe.forEach((u, i) => { coinMetaCache[u.name] = { szDecimals: u.szDecimals, pxDecimals: u.pxDecimals, index: i }; });

        setInterval(() => { totalTradesPerHour = 0; }, 3600000);

        let siklus = 0;
        const loop = async () => {
            siklus++;
            console.log(`\n⏰ ════════ SIKLUS #${siklus} ════════`);

            try {
                const allPrices = await fetchHL({ type: 'allMids' });

                // Hitung Total Uang Simulator (Saldo + Margin Aktif + Unrealized PNL)
                let totalUnrealizedPnl = 0;
                let marginInUse = 0;
                simulatedPositions.forEach(p => {
                    const currentPx = parseFloat(allPrices[p.coin]);
                    let pnl = p.side === 'LONG' ? (currentPx - p.entryPrice) * p.size : (p.entryPrice - currentPx) * p.size;
                    totalUnrealizedPnl += pnl;
                    marginInUse += p.margin;
                });

                let simulatedAccValue = simulatedBalance + marginInUse + totalUnrealizedPnl;

                console.log(`💰 Equity: $${simulatedAccValue.toFixed(4)} | Saldo Sisa: $${simulatedBalance.toFixed(4)} | Posisi: ${simulatedPositions.length}/${MAX_POSITIONS}`);

                // Broadcast Update ke Web Dashboard
                io.emit('stats_update', {
                    equity: simulatedAccValue,
                    balance: simulatedBalance,
                    posCount: `${simulatedPositions.length}`,
                    pnl: totalUnrealizedPnl,
                    cycle: siklus,
                    positions: simulatedPositions.map(p => {
                        const currentPx = parseFloat(allPrices[p.coin]);
                        let currentPnl = p.side === 'LONG' ? (currentPx - p.entryPrice) * p.size : (p.entryPrice - currentPx) * p.size;
                        return { ...p, currentPnl };
                    })
                });

                if (simulatedPositions.length > 0) {
                    await manageSimulatedPositions(allPrices);
                }

                if (simulatedPositions.length >= MAX_POSITIONS) {
                    console.log(`⛔ Posisi penuh. Menunggu exit...`);
                } else {
                    const scanPromises = PRIORITY_COINS.slice(0, TOP_COINS).map(async (coin) => {
                        let currentPx = parseFloat(allPrices[coin]);
                        const posExists = simulatedPositions.some(p => p.coin === coin);
                        if (posExists) return;

                        const klines = await fetchRealCandles(coin);
                        if (!klines) return;

                        if (isNaN(currentPx)) currentPx = klines[klines.length - 1].c;

                        const mathData = analyzeSetup(klines, currentPx);

                        // 1. Kalau Quant bilang HOLD, langsung kirim ke UI dan udahan.
                        if (mathData.signal === 'HOLD') {
                            io.emit('analyzing_coin', {
                                coin: coin, price: currentPx, rsi: mathData.rsi || 'N/A',
                                signal: 'HOLD',
                                reason: 'Setup tidak memenuhi kriteria (HOLD)'
                            });
                        }
                        // 2. Kalau Quant ngasih Sinyal, baru kita bangunin AI!
                        else {
                            const aiDecision = await callAIDecision(coin, currentPx, mathData, simulatedBalance);

                            // Kalau AI Setuju LONG/SHORT
                            if (aiDecision.action === 'LONG' || aiDecision.action === 'SHORT') {

                                // HACKER MOVE: Gak usah dengerin size dari AI, PAKSA ALL-IN!
                                let reqMargin = simulatedBalance;

                                // Fallback leverage kalo AI rese' ngirimin JSON gak lengkap
                                const aiLev = parseInt(aiDecision.leverage) || 50;

                                if (reqMargin >= 0.5) {
                                    const sukses = await executeSimulatedOrder(coin, aiDecision.action, reqMargin, currentPx, aiLev);

                                    if (sukses) {
                                        io.emit('analyzing_coin', {
                                            coin, price: currentPx, rsi: mathData.rsi || 'N/A',
                                            signal: aiDecision.action,
                                            reason: `AI APPROVED: Hajar All-In $${reqMargin.toFixed(2)}!`
                                        });
                                    }
                                } else {
                                    io.emit('analyzing_coin', {
                                        coin, price: currentPx, rsi: mathData.rsi || 'N/A',
                                        signal: 'SKIP',
                                        reason: `Saldo simulasi habis/kurang dari $0.5!`
                                    });
                                }
                            }
                            // Kalau AI Nolak / Takut
                            else {
                                io.emit('analyzing_coin', {
                                    coin, price: currentPx, rsi: mathData.rsi || 'N/A',
                                    signal: 'HOLD',
                                    reason: `AI REJECT: ${aiDecision.reason || 'Tidak ada alasan'}`
                                });
                            }
                        }
                    });

                    await Promise.all(scanPromises);
                }
            } catch (e) { console.error(`❌ Error Siklus:`, e.message); }

            setTimeout(loop, LOOP_MS);
        };
        loop();

    } catch (error) {
        setTimeout(runEngine, 5000);
    }
}

runEngine();
