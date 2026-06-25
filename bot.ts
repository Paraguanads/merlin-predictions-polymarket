import { Side } from '@polymarket/clob-client';
import { ethers } from 'ethers';
import axios from 'axios';
import fs from 'fs';
import { config } from './config.js';
import logger from './logger.js';
import { 
    TRADES_FILE, 
    atomicWriteTrades, 
    markTradeSettled, 
    loadActiveBetsFromHistory,
    safeLoadTrades
} from './trades.js';
import { 
    notify, 
    pollTelegram, 
    initTelegramOffset 
} from './telegram.js';
import { 
    haikuFilter, 
    newsCheck, 
    aiPostMortem, 
    clearAiCaches 
} from './ai.js';
import { handleCommand as dispatchTelegramCommand } from './commands.js';
import { 
    provider, 
    client, 
    relayClient, 
    userAddress, 
    CTF_IFACE, 
    getMarketStatus, 
    analyzeBook, 
    cancelStaleOpenOrders 
} from './exchange.js';

console.log = (...args: any[]) => {
    const msg = args.map(a => typeof a === 'object' ? JSON.stringify(a) : a).join(' ');
    const cleaned = msg.replace(/^\[\d{2}:\d{2}:\d{2}\.\d{3}\]\s*/, '');
    logger.info(cleaned);
};
console.error = (...args: any[]) => {
    const msg = args.map(a => typeof a === 'object' ? JSON.stringify(a) : a).join(' ');
    const cleaned = msg.replace(/^\[\d{2}:\d{2}:\d{2}\.\d{3}\]\s*/, '');
    logger.error(cleaned);
};

console.log(`--- ${config.botName} v1.0 | HUNTER MODE | ${config.dryRun ? 'SIMULATION (DRY RUN)' : 'REAL'} ---`);

const activeBets = new Map<string, number>();
const recentlyRedeemed = new Map<string, number>();

async function handlePostMortem() {
    try {
        const history = safeLoadTrades();
        const settled = history.filter(t => t.settled);
        const analysis = await aiPostMortem(settled);
        await notify(`<b>${config.botName} — AI Analysis (${settled.length} trades)</b>\n\n${analysis.substring(0, 3500)}`);
    } catch (e: any) {
        console.log(`[POSTMORTEM] Error: ${e.message}`);
    }
}

async function deepRedeem() {
    if (config.dryRun) {
        console.log(`[REDEEM] [DRY RUN] Verifying resolution of virtual positions...`);
        try {
            if (!fs.existsSync(TRADES_FILE)) return;
            const history = JSON.parse(fs.readFileSync(TRADES_FILE, 'utf-8')) as any[];
            const activeVirtualTrades = history.filter((t: any) => t.dryRun && !t.settled);
            
            for (const t of activeVirtualTrades) {
                const marketData = await getMarketStatus(t.marketId);
                if (!marketData || marketData.length === 0) continue;
                const market = marketData[0];
                if (!market.closed) continue;

                const finalPrices = JSON.parse(market.outcomePrices || '[]');
                const outcomes    = JSON.parse(market.outcomes || '[]');

                let winnerIdx = -1;
                for (let i = 0; i < finalPrices.length; i++) {
                    if (parseFloat(finalPrices[i]) >= 0.99) { winnerIdx = i; break; }
                }
                if (winnerIdx === -1) continue;

                const isWinner = (t.outcome === outcomes[winnerIdx]);
                if (isWinner) {
                    console.log(`[$$$] [DRY RUN] Virtual Market Won!: ${t.question}`);
                    markTradeSettled(t.conditionId, 'WIN', undefined, handlePostMortem);
                    await notify(`<b>${config.botName} — VIRTUAL REWARD CLAIMED</b>\n${t.question}`);
                } else {
                    console.log(`[!] [DRY RUN] Virtual Market Lost: ${t.question}`);
                    markTradeSettled(t.conditionId, 'LOSS', undefined, handlePostMortem);
                    await notify(`<b>${config.botName} — VIRTUAL LOSS RECORDED</b>\n${t.question}`);
                }
                activeBets.delete(t.conditionId);
            }
        } catch (e: any) {
            console.log(`[ERROR Redeem Dry Run]: ${e.message}`);
        }
        return;
    }

    console.log(`[REDEEM] Querying positions for ${userAddress.substring(0, 8)}...`);
    try {
        const positionsResp = await axios.get('https://data-api.polymarket.com/positions', { params: { user: userAddress }, timeout: 8000 });
        const positions = positionsResp.data || [];
        const apiActive = new Set<string>();

        if (!positions.length) {
            console.log(`[REDEEM] Empty portfolio.`);
        } else {
            console.log(`[REDEEM] ${positions.length} positions. Verifying claims...`);
            for (const pos of positions) {
                if (parseFloat(pos.size || '0') <= 0) continue;
                console.log(`[DEBUG] ${pos.title} | size: ${pos.size} | redeemable: ${pos.redeemable}`);

                if (pos.redeemable && pos.conditionId) {
                    const lastRedeem = recentlyRedeemed.get(pos.conditionId) || 0;
                    if (Date.now() - lastRedeem < 15 * 60 * 1000) {
                        console.log(`[REDEEM] Cooldown active for: ${pos.title}`);
                        continue;
                    }
                    console.log(`[!] Market Won: ${pos.title}`);
                    try {
                        const data = CTF_IFACE.encodeFunctionData('redeemPositions', [config.addresses.usdc, ethers.constants.HashZero, pos.conditionId, [1, 2]]);
                        const response = await relayClient.execute([{ to: config.addresses.ctf, data, value: '0' }], 'Redeem positions');
                        const result = await response.wait();
                        if (result?.state === 'STATE_CONFIRMED' || result?.state === 'STATE_MINED') {
                            console.log(`[$$$] Reward claimed! (${result?.state})`);
                            recentlyRedeemed.set(pos.conditionId, Date.now());
                            markTradeSettled(pos.conditionId, 'WIN', undefined, handlePostMortem);
                            await notify(`<b>${config.botName} — REWARD CLAIMED</b>\n${pos.title}`);
                        } else {
                            console.log(`[INFO] Redeem state: ${result?.state} — will retry`);
                        }
                    } catch (err: any) {
                        const msg = err.message || '';
                        if (msg.includes('already redeemed') || msg.includes('balance')) {
                            console.log(`[INFO] Already redeemed or zero balance: ${msg}`);
                            recentlyRedeemed.set(pos.conditionId, Date.now());
                        } else if (msg.includes('nonce') || msg.includes('gas')) {
                            console.log(`[WARN] Network error on redeem: ${msg}`);
                        } else {
                            console.log(`[INFO] Failed claim: ${msg}`);
                        }
                    }
                } else if (pos.conditionId) {
                    apiActive.add(pos.conditionId);
                }
            }
        }

        const now = Date.now();
        for (const [cond, ts] of activeBets.entries()) {
            if (apiActive.has(cond)) activeBets.set(cond, now);
            else if (now - ts > 5 * 60 * 1000) activeBets.delete(cond);
        }
        for (const cond of apiActive) {
            if (!activeBets.has(cond)) activeBets.set(cond, now);
        }
    } catch (e: any) { console.log(`[ERROR Redeem]: ${e.message}`); }
}

async function managePositions() {
    try {
        let activePositions: any[] = [];
        
        if (config.dryRun) {
            if (!fs.existsSync(TRADES_FILE)) return;
            const history = JSON.parse(fs.readFileSync(TRADES_FILE, 'utf-8')) as any[];
            const activeVirtual = history.filter((t: any) => t.dryRun && !t.settled);
            activePositions = activeVirtual.map((t: any) => ({
                title: t.question,
                conditionId: t.conditionId,
                asset: t.tokenId,
                size: String(t.size),
                virtual: true
            }));
        } else {
            const positionsResp = await axios.get('https://data-api.polymarket.com/positions', { params: { user: userAddress }, timeout: 8000 });
            activePositions = (positionsResp.data || []).filter((pos: any) => parseFloat(pos.size || '0') > 0 && !pos.redeemable);
        }

        if (!activePositions.length) return;

        let history: any[] = [];
        if (fs.existsSync(TRADES_FILE)) history = JSON.parse(fs.readFileSync(TRADES_FILE, 'utf-8'));

        for (const pos of activePositions) {
            const size = parseFloat(pos.size || '0');
            const trade = history.find((t: any) => t.conditionId === pos.conditionId && !t.settled);
            const entryPrice = trade?.priceAtEntry || 1.0;

            const tokenId = pos.asset;
            if (!tokenId) continue;

            const book = await client.getOrderBook(tokenId);
            const bids = book?.bids || [];
            if (!bids.length) continue;

            const bestBid = Math.max(...bids.map((b: any) => parseFloat(b.price)));

            let shouldSell = false;
            let logMsg = '';

            if (bestBid >= config.trading.takeProfitPrice) {
                shouldSell = true;
                logMsg = `[TAKE PROFIT] ${pos.title.substring(0, 40)} | Early claim! (Bids: ${bestBid.toFixed(2)})`;
            } else if (config.trading.stopLossPct > 0 && bestBid < entryPrice * (1 - config.trading.stopLossPct)) {
                shouldSell = true;
                logMsg = `[STOP LOSS] ${pos.title.substring(0, 40)} | ${(bestBid * 100).toFixed(0)}¢ (entry: ${(entryPrice * 100).toFixed(0)}¢, loss: ${((1 - bestBid / entryPrice) * 100).toFixed(0)}%)`;
            }

            if (shouldSell) {
                console.log(`${logMsg} -> Liquidating ${size.toFixed(2)} shares...`);
                
                if (config.dryRun) {
                    const sellPrice = Math.max(0.005, bestBid - 0.01);
                    const isTP = bestBid >= config.trading.takeProfitPrice;
                    console.log(`[SUCCESS] [DRY RUN] Position liquidated virtually (${isTP ? 'TP' : 'SL'}).`);
                    markTradeSettled(pos.conditionId, isTP ? 'TAKEPROFIT' : 'LOSS', sellPrice, handlePostMortem);
                    activeBets.delete(pos.conditionId);

                    if (isTP) {
                        await notify(`<b>${config.botName} — VIRTUAL TAKE PROFIT</b>\n${pos.title.substring(0, 70)}\nSold @ ${bestBid.toFixed(2)} | Capital freed`);
                    } else {
                        await notify(`<b>${config.botName} — VIRTUAL STOP LOSS</b>\n${pos.title.substring(0, 70)}\nSlot freed after stop-loss loss.`);
                    }
                } else {
                    try {
                        const tick = await client.getTickSize(tokenId);
                        const sellPrice = Math.max(0.005, bestBid - 0.01);
                        const res = await client.createAndPostOrder(
                            { tokenID: tokenId, price: sellPrice, size: size, side: Side.SELL },
                            { tickSize: tick as any }
                        );

                        if (res?.success) {
                            const isTP = bestBid >= config.trading.takeProfitPrice;
                            console.log(`[SUCCESS] Position liquidated (${isTP ? 'TP' : 'MK'}).`);
                            markTradeSettled(pos.conditionId, isTP ? 'TAKEPROFIT' : 'LOSS', sellPrice, handlePostMortem);
                            activeBets.delete(pos.conditionId);

                            if (isTP) {
                                await notify(`<b>${config.botName} — TAKE PROFIT</b>\n${pos.title.substring(0, 70)}\nSold @ ${bestBid.toFixed(2)} | Capital freed`);
                            } else {
                                await notify(`<b>${config.botName} — MERCY KILL</b>\n${pos.title.substring(0, 70)}\nSlot freed after terminal loss.`);
                            }
                        }
                    } catch (e: any) {
                        console.log(`[ERROR] managePositions: ${e.message}`);
                    }
                }
            }
        }
    } catch (e: any) { console.log(`[ERROR Manage]: ${e.message}`); }
}

async function handleTelegramCommand(text: string) {
    try {
        const context = {
            lastKnownBalance,
            activeBetsSize: activeBets.size,
            cycleCount
        };
        const response = await dispatchTelegramCommand(text, context);
        if (response) {
            await notify(response);
        }
    } catch (e: any) {
        console.log(`[TELEGRAM] Command error: ${e.message}`);
    }
}

let cycleCount = 0;
let lastKnownBalance = 0;
let lastSummaryTime = Date.now();
const SUMMARY_INTERVAL_MS = 30 * 60 * 1000;

async function run() {
    cycleCount++;
    try {
        if (cycleCount % 50 === 0) {
            clearAiCaches();
        }
        console.log(`\n======= CYCLE ACTIVATED (Nº ${cycleCount}) =======`);
        
        if (cycleCount === 1) {
            await notify(
                `<b>${config.botName} — STARTED</b>\n` +
                `Range: ${config.trading.minPrice}-${config.trading.maxPrice} | ` +
                `Slots: ${config.trading.maxConcurrentBets} | ` +
                `BET: ${(config.trading.betPct * 100).toFixed(0)}%`
            );
        }
        
        await cancelStaleOpenOrders();
        await deepRedeem();
        await managePositions();

        let balance = 0;
        if (config.dryRun) {
            let spent = 0;
            let earned = 0;
            const INITIAL_BALANCE = config.trading.dryRunInitialBalance;
            try {
                if (fs.existsSync(TRADES_FILE)) {
                    const history = JSON.parse(fs.readFileSync(TRADES_FILE, 'utf-8')) as any[];
                    for (const t of history) {
                        if (t.dryRun) {
                            const cost = t.priceAtEntry * t.size;
                            spent += cost;
                            if (t.settled) {
                                if (t.result === 'WIN') {
                                    earned += t.size;
                                } else if (t.result === 'TAKEPROFIT') {
                                    earned += t.size * (t.exitPrice ?? config.trading.takeProfitPrice);
                                } else if (t.result === 'LOSS') {
                                    earned += t.size * (t.exitPrice ?? 0);
                                }
                            }
                        }
                    }
                }
            } catch (e) { }
            balance = INITIAL_BALANCE - spent + earned;
        } else {
            const usdcContract = new ethers.Contract(config.addresses.usdc, ['function balanceOf(address) view returns (uint256)'], provider);
            balance = parseFloat((await usdcContract.balanceOf(userAddress)).toString()) / 1e6;
        }
        lastKnownBalance = balance;
        console.log(`[INFO] Balance: ${balance.toFixed(4)} USDC | Active bets: ${activeBets.size}/${config.trading.maxConcurrentBets}`);

        if (Date.now() - lastSummaryTime >= SUMMARY_INTERVAL_MS) {
            lastSummaryTime = Date.now();
            await notify(`<b>${config.botName} — Summary</b>\nBalance: $${balance.toFixed(2)} USDC\nSlots: ${activeBets.size}/${config.trading.maxConcurrentBets} active\nCycles: ${cycleCount}`);
        }

        if (balance < config.trading.betAmountUsdc) {
            console.log(`[Zzz] Low balance ($${balance.toFixed(4)}). Waiting for redeems...`);
        } else {
            const now = Date.now();
            const windowEnd = now + config.trading.timeWindowMinutes * 60 * 1000;
            let allRelevant: any[] = [];
            let offset = 0, more = true, requests = 0;
            const MAX_REQUESTS = 20;
            const GAMMA_API_MARKETS = 'https://gamma-api.polymarket.com/markets';
            
            while (more && requests < MAX_REQUESTS) {
                const response = await axios.get(GAMMA_API_MARKETS, {
                    params: { active: true, closed: false, order: 'endDate', ascending: true, limit: 100, offset },
                    timeout: 10000,
                });
                const data = response.data;
                requests++;
                if (data && data.length > 0) {
                    const last = data[data.length - 1];
                    const lastEndDate = new Date(last.endDate).getTime();
                    const withFuture = data.filter((m: any) => new Date(m.endDate).getTime() > now);
                    allRelevant = allRelevant.concat(withFuture);

                    if (lastEndDate > windowEnd) {
                        more = false;
                    } else if (withFuture.length === 0 && lastEndDate < now) {
                        offset += 500;
                    } else if (data.length < 100) {
                        more = false;
                    } else {
                        offset += 100;
                    }

                    if (offset >= 2000) {
                        more = false;
                    }
                } else more = false;
            }
            console.log(`[INFO] ${allRelevant.length} future markets found (${requests} requests, final offset: ${offset})`);

            const isExcluded = (m: any) => {
                const text = ((m.question || '') + ' ' + (m.category || '')).toLowerCase();
                if (config.exclusions.crypto.some(kw => text.includes(kw.trim().toLowerCase()))) return true;
                if (config.exclusions.weather.some(kw => text.includes(kw.trim().toLowerCase()))) return true;
                if (config.exclusions.shitMarkets.some(kw => text.includes(kw.trim().toLowerCase()))) return true;
                if (config.trading.blockLiveSports && config.exclusions.liveSports.some(kw => text.includes(kw.trim().toLowerCase()))) return true;
                return false;
            };

            const inWindow = allRelevant
                .filter(m => {
                    if (isExcluded(m)) return false;

                    if (config.trading.blockOuMarkets) {
                        const title = (m.question || '').toLowerCase();
                        if (title.includes('o/u') || title.includes('over/under') || title.includes('spread')) return false;
                    }

                    const vol = parseFloat(m.volume || m.volumeNum || '0');
                    const prices = JSON.parse(m.outcomePrices || '[]');
                    const maxP = Math.max(...prices.map(Number));
                    return vol >= config.trading.minVolume && maxP >= config.trading.minPrice && maxP <= config.trading.maxPrice;
                })
                .sort((a, b) => {
                    const minsA = (new Date(a.endDate).getTime() - now) / 60000;
                    const minsB = (new Date(b.endDate).getTime() - now) / 60000;
                    const maxA = Math.max(...JSON.parse(a.outcomePrices || '[]').map(Number));
                    const maxB = Math.max(...JSON.parse(b.outcomePrices || '[]').map(Number));
                    if (Math.abs(maxB - maxA) > 0.03) return maxB - maxA;
                    return (1 - maxB) / minsB - (1 - maxA) / minsA;
                });

            let cntExcluded = 0, cntVol = 0, cntPrice = 0;
            for (const m of allRelevant) {
                if (isExcluded(m)) { cntExcluded++; continue; }
                const vol = parseFloat(m.volume || m.volumeNum || '0');
                const maxP = Math.max(...JSON.parse(m.outcomePrices || '[]').map(Number));
                if (vol < config.trading.minVolume) { cntVol++; continue; }
                if (maxP < config.trading.minPrice || maxP > config.trading.maxPrice) cntPrice++;
            }
            console.log(`[INFO] ${allRelevant.length} markets → ${inWindow.length} candidates | blocked: excluded=${cntExcluded} vol=${cntVol} price=${cntPrice}`);

            const haikuSkip = await haikuFilter(inWindow);
            const candidates = haikuSkip.size > 0 ? inWindow.filter(m => !haikuSkip.has(m.conditionId)) : inWindow;

            const dynamicBetAmount = Math.max(1.0, balance * config.trading.betPct);
            console.log(`[STRATEGY] Dynamic bet: $${dynamicBetAmount.toFixed(2)} (${(config.trading.betPct * 100).toFixed(0)}% of balance)`);

            let remainingBalance = balance;

            const onDiskUnsettled = new Set<string>();
            const onDiskQuestions = new Set<string>();
            try {
                const hist: any[] = JSON.parse(fs.readFileSync(TRADES_FILE, 'utf-8'));
                for (const t of hist) {
                    if (!t.settled && t.conditionId) {
                        onDiskUnsettled.add(t.conditionId);
                        if (t.question) onDiskQuestions.add(t.question.toLowerCase().trim());
                    }
                }
            } catch { }

            const activeMatchups = new Set<string>();
            for (const q of onDiskQuestions) {
                const m = q.match(/\b([\w\s]+)\s+vs\.?\s+([\w\s]+)/i);
                if (m) activeMatchups.add(`${m[1].trim()} vs ${m[2].trim().split(' ')[0]}`);
            }

            for (const market of candidates) {
                if (remainingBalance < dynamicBetAmount) { 
                    console.log(`[STOP] Insufficient balance for next dynamic bet`); 
                    break; 
                }
                if (activeBets.has(market.conditionId) || onDiskUnsettled.has(market.conditionId)) continue;

                const mq = (market.question || '').toLowerCase();
                const vsMatch = mq.match(/\b([\w\s]+)\s+vs\.?\s+([\w\s]+)/i);
                if (vsMatch) {
                    const matchKey = `${vsMatch[1].trim()} vs ${vsMatch[2].trim().split(' ')[0]}`;
                    if (activeMatchups.has(matchKey)) {
                        console.log(`[SKIP] Match already bet on (other outcome): ${market.question.substring(0, 50)}`);
                        continue;
                    }
                }

                if (activeBets.size >= config.trading.maxConcurrentBets) { 
                    console.log(`[STOP] Max concurrent bets limit reached`); 
                    break; 
                }

                try {
                    const prices = JSON.parse(market.outcomePrices || '[]');
                    const outcomes = JSON.parse(market.outcomes || '[]');
                    const ids = JSON.parse(market.clobTokenIds || '[]');
                    let idx = 0, maxP = -1;
                    for (let i = 0; i < prices.length; i++) { 
                        if (parseFloat(prices[i]) > maxP) { 
                            maxP = parseFloat(prices[i]); 
                            idx = i; 
                        } 
                    }

                    const minsLeft = (new Date(market.endDate).getTime() - now) / 60000;
                    if (minsLeft < config.trading.minMinutesLeft) {
                        console.log(`[SKIP] Only ${minsLeft.toFixed(1)}min remaining — too close to closure`);
                        continue;
                    }

                    const newsSafe = await newsCheck(market.question, market.conditionId);
                    if (!newsSafe) { 
                        console.log(`[SKIP] Discarded due to recent news`); 
                        continue; 
                    }

                    const winnerId = ids[idx];
                    const book = await client.getOrderBook(winnerId);

                    const analysis = analyzeBook(book, dynamicBetAmount, maxP);
                    const retPerMin = ((1 - maxP) / minsLeft * 100).toFixed(3);
                    console.log(`[EVAL] ${market.question.substring(0, 50)} | ${outcomes[idx]} @ ${(maxP * 100).toFixed(0)}¢ | spread: ${analysis.spread.toFixed(3)} | vol: $${parseFloat(market.volume || '0').toFixed(0)} | ${minsLeft.toFixed(1)}min | r/min: ${retPerMin}%`);

                    if (!analysis.ok) {
                        console.log(`[SKIP] ${analysis.reason}`);
                        continue;
                    }

                    const limitP = Math.min(0.97, analysis.bestAsk);

                    if (limitP < config.trading.minPrice) {
                        console.log(`[SECURITY] Price dropped to ${limitP.toFixed(3)} (minimum: ${config.trading.minPrice}). Aborting execution.`);
                        continue;
                    }
                    if (limitP > config.trading.maxPrice) {
                        console.log(`[SECURITY] Price rose to ${limitP.toFixed(3)} (maximum: ${config.trading.maxPrice}). Aborting execution.`);
                        continue;
                    }

                    const profitPct = (1 - limitP);
                    if (profitPct < config.trading.minProfitPct) {
                        console.log(`[SKIP] Return ${(profitPct * 100).toFixed(1)}% < minimum ${(config.trading.minProfitPct * 100).toFixed(1)}% — slot too expensive`);
                        continue;
                    }
                    
                    const tick = await client.getTickSize(winnerId);
                    const minSize = parseFloat(book?.min_order_size || '1');
                    const shares = Math.max(minSize, Math.ceil((dynamicBetAmount / limitP) * 100) / 100);
                    const cost = shares * limitP;
                    const forcedByMinSize = shares === minSize;

                    if (!forcedByMinSize && cost > dynamicBetAmount * 1.5) { 
                        console.log(`[SKIP] Cost $${cost.toFixed(2)} exceeds 1.5x dynamic budget`); 
                        continue; 
                    }
                    if (cost > remainingBalance) { 
                        console.log(`[SKIP] Cost $${cost.toFixed(2)} > balance $${remainingBalance.toFixed(2)}`); 
                        continue; 
                    }

                    console.log(`[ORDER] ${shares} shares @ $${limitP.toFixed(4)} (cost: $${cost.toFixed(2)}) | ask$: $${analysis.askDepthUSDC.toFixed(2)} | bid$: $${analysis.bidDepthUSDC.toFixed(2)}`);

                    let orderSuccess = false;
                    let orderResponse: any = null;

                    if (config.dryRun) {
                        orderSuccess = true;
                        orderResponse = { success: true, dryRun: true };
                        console.log(`[DRY RUN] Simulating successful buy of ${shares} shares @ $${limitP.toFixed(4)}`);
                    } else {
                        const res = await client.createAndPostOrder(
                            { tokenID: winnerId, price: limitP, size: shares, side: Side.BUY },
                            { tickSize: tick as any }
                        );
                        orderSuccess = res?.success || false;
                        orderResponse = res;
                    }

                    if (orderSuccess) {
                        remainingBalance -= cost;
                        console.log(`[SUCCESS] [${config.dryRun ? 'DRY RUN' : 'REAL'}] ${market.question.substring(0, 50)} | balance: $${remainingBalance.toFixed(4)}`);
                        activeBets.set(market.conditionId, Date.now());
                        if (vsMatch) activeMatchups.add(`${vsMatch[1].trim()} vs ${vsMatch[2].trim().split(' ')[0]}`);
                        await notify(`<b>${config.botName} — ${config.dryRun ? 'VIRTUAL' : 'REAL'} BET</b>\n${market.question.substring(0, 80)}\n<b>${outcomes[idx]}</b> @ ${(limitP * 100).toFixed(1)}¢ | Cost: $${cost.toFixed(2)}\n${minsLeft.toFixed(0)}min left | Return: ${(profitPct * 100).toFixed(1)}%`);
                        
                        const history = JSON.parse(fs.readFileSync(TRADES_FILE, 'utf-8'));
                        history.push({
                            timestamp: new Date().toISOString(),
                            marketId: market.id,
                            conditionId: market.conditionId,
                            tokenId: winnerId,
                            question: market.question,
                            outcome: outcomes[idx],
                            priceAtEntry: limitP,
                            size: shares,
                            endDate: market.endDate,
                            settled: false,
                            askDepth: analysis.askDepthUSDC,
                            bidDepth: analysis.bidDepthUSDC,
                            retPerMin: parseFloat(retPerMin),
                            dryRun: config.dryRun
                        });
                        atomicWriteTrades(history);
                    } else {
                        console.log(`[FAIL] Buy order rejected:`, JSON.stringify(orderResponse));
                    }
                } catch (e: any) { console.log(`[ERROR] ${market.question}: ${e.message}`); }
            }
        }
    } catch (e: any) {
        console.error(`[!] Error:`, e.message);
        await notify(`<b>${config.botName} — ERROR</b>\n${e.message}`);
    }
    setTimeout(run, 30000);
}

loadActiveBetsFromHistory(activeBets);
initTelegramOffset();
pollTelegram(handleTelegramCommand);
run();
