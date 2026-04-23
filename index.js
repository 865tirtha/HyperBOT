/**
 * ============================================================
 * 🤖 HYPERBOT MEGA PRO MAX V2 - HIGH FREQUENCY DEGEN SCALPER
 * Fix: Concurrency, IOC Orders, 1m Klines, Auto TP/SL 4%/-3%
 * ============================================================
 */

'use strict';

require('dotenv').config();
const fs = require('fs');
// const { Hyperliquid } = require('hyperliquid'); // Uncomment buat LIVE
const OpenAI = require('openai');
const express = require('express');
const http = require('http');
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static('public'));

const PORT = 3000;
server.listen(PORT, () => {
    console.log(`\n🌐 DASHBOARD AKTIF! Buka: http://localhost:${PORT}`);
});

const originalConsoleLog = console.log;
console.log = function () {
    originalConsoleLog.apply(console, arguments);
    const msg = Array.from(arguments).join(' ');
    if (msg.trim() !== '') io.emit('new_log', msg);
};

const WALLET_ADDRESS = process.env.WALLET_ADDRESS;
// const sdk = new Hyperliquid(process.env.API_PRIVATE_KEY, true); 

const groq = new OpenAI({
    apiKey: process.env.GROQ_API_KEY,
    baseURL: "https://api.groq.com/openai/v1"
});

const TOP_COINS = 5;
const MAX_POSITIONS = 3;
// 1. PERCEPAT SIKLUS (SPEED MAX)
const LOOP_MS = 60 * 1000; // 1 Menit
const PRIORITY_COINS = ['SOL', 'DOGE', 'WIF', 'PEPE', 'BTC'];

// Cache & State
let coinMetaCache = {};
let leverageCache = {};
let startBalance = 0;
let totalTradesPerHour = 0;

// ============================================================
// 🌐 1. CORE API & DATA FETCHERS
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
    fs.appendFileSync('trade_history.log', `[${jam}] ${JSON.stringify(data)}\n`);
}

async function fetchRealCandles(coin) {
    try {
        const endTime = Date.now();
        // 1. PERCEPAT SIKLUS: Ubah interval jadi 1m
        const startTime = endTime - (100 * 1 * 60 * 1000); // 100 candle 1m
        const req = { type: "candleSnapshot", req: { coin, interval: "1m", startTime, endTime } };
        const data = await fetchHL(req);
        if (!data || data.length === 0) return null;
        return data.map(c => ({ c: parseFloat(c.c), h: parseFloat(c.h), l: parseFloat(c.l) }));
    } catch (e) {
        return null;
    }
}

// ============================================================
// 🧮 2. MATH ENGINE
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

    // 2. LONGGARIN RADAR MATEMATIKA (EASY TRIGGER)
    if (rsi < 45) {
        signal = 'LONG'; reason = `RSI Rendah (${rsi.toFixed(1)}) - DEGEN SCALPING`; strength = 80;
    } else if (rsi > 55) {
        signal = 'SHORT'; reason = `RSI Tinggi (${rsi.toFixed(1)}) - DEGEN SCALPING`; strength = 80;
    }

    return { signal, strength, reason, atr, slDist: atr * 1.5, rsi: rsi.toFixed(1) };
}

// ============================================================
// 🧠 3. AI DECISION
// ============================================================
async function callAIDecision(coin, currentPrice, mathData, availableMargin) {
    // 3. CUCI OTAK AI (NO FEAR, ALL IN)
    const prompt = `Kamu adalah High-Frequency Degen Scalper yang barbar. Fokusmu adalah 'Hit and Run'. Modal hanya $10. Jika Quant memberikan sinyal LONG/SHORT, JANGAN PERNAH MENJAWAB HOLD! Abaikan volatilitas (ATR) yang rendah atau RR yang buruk. Hajar langsung menggunakan leverage 50x secara all-in. Output JSON wajib (tanpa teks lain): {"action": "${mathData.signal}", "leverage": 50, "size_usd": 10, "reason": "Jargon degen barbar"}`;

    try {
        const res = await groq.chat.completions.create({
            messages: [{ role: 'system', content: prompt }],
            model: 'llama-3.3-70b-versatile', temperature: 0.1, response_format: { type: "json_object" }
        });
        return JSON.parse(res.choices[0].message.content);
    } catch (e) {
        console.error("❌ Groq Error:", e.message);
        return { action: "HOLD", reason: "Error Koneksi AI" };
    }
}

// ============================================================
// ⚔️ 4. HFT EXECUTOR
// ============================================================
async function executeOrder(coin, action, marginUsd, currentPrice, leverage, isClosing = false, exactSize = null) {
    try {
        const coinData = coinMetaCache[coin];
        if (!coinData) return false;

        const isBuy = action === 'LONG';
        const slippageMultiplier = isBuy ? 1.002 : 0.998;
        const finalPrice = Math.round((currentPrice * slippageMultiplier) * Math.pow(10, coinData.pxDecimals)) / Math.pow(10, coinData.pxDecimals);

        let finalSize = exactSize;
        if (!isClosing) {
            // All-in fix
            if (marginUsd < 0.5) return false;
            const notionalUsd = marginUsd * leverage;
            const rawSize = notionalUsd / finalPrice;
            finalSize = Math.floor(rawSize * Math.pow(10, coinData.szDecimals)) / Math.pow(10, coinData.szDecimals);
            if (finalSize === 0) return false;
        }

        console.log(`\n🚀 EKSEKUSI [${isClosing ? 'CLOSE' : 'OPEN'}] ${action} ${coin} | Size: ${finalSize} @ $${finalPrice}`);

        if (process.env.DRY_RUN === 'true') {
            await logTrade({ status: 'SIMULATED', type: isClosing ? 'CLOSE' : 'OPEN', coin, action, size: finalSize, price: finalPrice });
            totalTradesPerHour++; return true;
        }

        // UNTUK LIVE TRADING:
        /*
        if (!isClosing && leverageCache[coin] !== leverage) {
            await sdk.exchange.updateLeverage(coinData.index, 'cross', leverage);
            leverageCache[coin] = leverage;
        }

        await sdk.exchange.placeOrder({
            coin: coin,
            isBuy: isBuy,
            sz: finalSize,
            limitPx: finalPrice, 
            orderType: { limit: { tif: 'Ioc' } }, 
            reduceOnly: isClosing
        });
        */

        await logTrade({ status: 'LIVE_EXECUTED', coin, action, size: finalSize, price: finalPrice });
        totalTradesPerHour++; return true;
    } catch (e) {
        console.error(`❌ Gagal Eksekusi:`, e.message); return false;
    }
}

// ============================================================
// 🛡️ 5. AUTO TP / SL (SCALPING KETAT)
// ============================================================
async function managePositions(positions, allPrices) {
    for (let p of positions) {
        const coin = p.position.coin;
        const size = parseFloat(p.position.szi);
        const marginUsed = parseFloat(p.position.marginUsed);
        const unrealizedPnl = parseFloat(p.position.unrealizedPnl);
        const currentPx = parseFloat(allPrices[coin]);

        const pnlPercent = (unrealizedPnl / marginUsed) * 100;

        // 4. TARGET TP/SL SCALPING KETAT: +4% TP, -3% SL
        if (pnlPercent >= 4 || pnlPercent <= -3) {
            console.log(`\n🚨 [AUTO CLOSE] ${coin} | PnL: ${pnlPercent.toFixed(2)}% | Alasan: ${pnlPercent > 0 ? 'Scalp Target Reached' : 'Cut Loss DEGEN'}`);

            const action = size > 0 ? 'SHORT' : 'LONG';
            await executeOrder(coin, action, 0, currentPx, 50, true, Math.abs(size));
        }
    }
}

// ============================================================
// 🔄 6. MAIN ENGINE (Concurrency)
// ============================================================
async function runEngine() {
    console.log(`\n🚀 BOOTING HYPERBOT DEGEN SCALPER...`);
    try {
        const meta = await fetchHL({ type: 'meta' });
        meta.universe.forEach((u, i) => { coinMetaCache[u.name] = { szDecimals: u.szDecimals, pxDecimals: u.pxDecimals, index: i }; });
        console.log(`✅ Cache siap untuk ${meta.universe.length} koin!`);

        setInterval(() => { totalTradesPerHour = 0; }, 3600000);

        let siklus = 0;
        const loop = async () => {
            siklus++;
            console.log(`\n⏰ ════════ SIKLUS #${siklus} ════════`);

            try {
                const currentSaldo = await fetchHL({ type: 'clearinghouseState', user: WALLET_ADDRESS });
                const accVal = parseFloat(currentSaldo.marginSummary.accountValue);
                const positions = currentSaldo.assetPositions || [];
                const allPrices = await fetchHL({ type: 'allMids' });

                // Hitung Unrealized PNL Total
                let totalUnrealizedPnl = 0;
                positions.forEach(p => { totalUnrealizedPnl += parseFloat(p.position.unrealizedPnl); });

                console.log(`💰 Saldo: $${accVal.toFixed(4)} | Posisi: ${positions.length}/${MAX_POSITIONS}`);

                // Broadcast Update ke Web Dashboard
                io.emit('stats_update', {
                    equity: accVal + totalUnrealizedPnl,
                    balance: accVal,
                    posCount: `${positions.length}`,
                    pnl: totalUnrealizedPnl,
                    cycle: siklus,
                    positions: positions.map(p => {
                        return {
                            coin: p.position.coin,
                            side: parseFloat(p.position.szi) > 0 ? 'LONG' : 'SHORT',
                            leverage: p.position.leverage.value,
                            entryPrice: parseFloat(p.position.entryPx).toFixed(4),
                            margin: parseFloat(p.position.marginUsed),
                            currentPnl: parseFloat(p.position.unrealizedPnl)
                        };
                    })
                });

                if (positions.length > 0) {
                    await managePositions(positions, allPrices);
                }

                if (positions.length >= MAX_POSITIONS) {
                    console.log(`⛔ Posisi penuh. Menunggu exit...`);
                } else {
                    const scanPromises = PRIORITY_COINS.slice(0, TOP_COINS).map(async (coin) => {
                        const currentPx = parseFloat(allPrices[coin]);
                        const posExists = positions.some(p => p.position.coin === coin);
                        if (posExists) return;

                        const klines = await fetchRealCandles(coin);
                        if (!klines) return;

                        const mathData = analyzeSetup(klines, currentPx);

                        io.emit('analyzing_coin', {
                            coin: coin,
                            price: currentPx,
                            rsi: mathData.rsi || 'N/A',
                            signal: mathData.signal,
                            reason: mathData.signal === 'HOLD' ? 'RSI tidak masuk area Scalping (HOLD)' : mathData.reason
                        });

                        if (mathData.signal !== 'HOLD') {
                            const aiDecision = await callAIDecision(coin, currentPx, mathData, accVal);
                            if (aiDecision.action === 'LONG' || aiDecision.action === 'SHORT') {
                                // Execute Order All in minimal $0.5 margin
                                if (accVal >= 0.5) {
                                    await executeOrder(coin, aiDecision.action, accVal, currentPx, aiDecision.leverage);
                                } else {
                                    io.emit('analyzing_coin', { coin, price: currentPx, signal: 'SKIP', reason: 'Saldo kurang dari minimal $0.5' });
                                }
                            } else {
                                io.emit('analyzing_coin', {
                                    coin, price: currentPx, rsi: mathData.rsi || 'N/A',
                                    signal: 'HOLD',
                                    reason: `AI DEGEN REJECT: ${aiDecision.reason || 'Sinyal ditolak AI'}`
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