import fs from 'fs';
import path from 'path';
import { config } from './config.js';

const __dirname = path.resolve();
export const TRADES_DIR = path.join(__dirname, 'trades');
export const REAL_TRADES_FILE = path.join(TRADES_DIR, 'real_trades.json');
export const DRY_TRADES_FILE = path.join(TRADES_DIR, 'dry_trades.json');
export const TRADES_FILE = config.dryRun ? DRY_TRADES_FILE : REAL_TRADES_FILE;

if (!fs.existsSync(TRADES_DIR)) {
    fs.mkdirSync(TRADES_DIR, { recursive: true });
}

export type TradeResult = 'WIN' | 'TAKEPROFIT' | 'LOSS';

export interface Trade {
    timestamp: string;
    marketId: string;
    conditionId: string;
    tokenId: string;
    question: string;
    outcome: string;
    priceAtEntry: number;
    size: number;
    endDate: string;
    settled: boolean;
    settledAt?: string;
    result?: TradeResult;
    exitPrice?: number;
    askDepth?: number;
    bidDepth?: number;
    retPerMin?: number;
    dryRun: boolean;
}

runAutoMigration();

function runAutoMigration() {
    const oldTradesFile = path.join(__dirname, 'trades.json');
    if (fs.existsSync(oldTradesFile)) {
        try {
            const raw = fs.readFileSync(oldTradesFile, 'utf-8').trim();
            if (raw && raw !== '[]' && raw !== '') {
                const oldTrades = JSON.parse(raw) as any[];
                const dry = oldTrades.filter(t => t.dryRun);
                const real = oldTrades.filter(t => !t.dryRun);
                
                if (dry.length > 0) {
                    let existingDry: any[] = [];
                    try {
                        if (fs.existsSync(DRY_TRADES_FILE)) {
                            existingDry = JSON.parse(fs.readFileSync(DRY_TRADES_FILE, 'utf-8'));
                        }
                    } catch {
                        console.log(`[MIGRATION] [WARN] Failed to load dry trades file for migration. Starting clean.`);
                    }
                    fs.writeFileSync(DRY_TRADES_FILE, JSON.stringify([...existingDry, ...dry], null, 2));
                }
                if (real.length > 0) {
                    let existingReal: any[] = [];
                    try {
                        if (fs.existsSync(REAL_TRADES_FILE)) {
                            existingReal = JSON.parse(fs.readFileSync(REAL_TRADES_FILE, 'utf-8'));
                        }
                    } catch {
                        console.log(`[MIGRATION] [WARN] Failed to load real trades file for migration. Starting clean.`);
                    }
                    fs.writeFileSync(REAL_TRADES_FILE, JSON.stringify([...existingReal, ...real], null, 2));
                }
                console.log(`[MIGRATION] Migrated ${oldTrades.length} operations from root 'trades.json' to 'trades/' directory.`);
            }
            fs.renameSync(oldTradesFile, path.join(__dirname, 'trades.json.bak'));
        } catch (e: any) {
            console.log(`[MIGRATION] Error migrating trades.json: ${e.message}`);
        }
    }
}

export function safeLoadTrades(): Trade[] {
    if (!fs.existsSync(TRADES_FILE)) {
        try {
            fs.writeFileSync(TRADES_FILE, '[]');
        } catch {}
        return [];
    }

    try {
        const raw = fs.readFileSync(TRADES_FILE, 'utf-8').trim();
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed as Trade[];
        throw new Error("Data is not a JSON Array");
    } catch (e: any) {
        console.log(`[WARN] Database file corrupted or invalid: ${e.message}`);
        try {
            const corruptedPath = TRADES_FILE + '.corrupted';
            if (fs.existsSync(TRADES_FILE)) {
                fs.renameSync(TRADES_FILE, corruptedPath);
                console.log(`[SAFETY] Corrupted database backed up to: ${corruptedPath}`);
            }
            fs.writeFileSync(TRADES_FILE, '[]');
            console.log(`[SAFETY] Initialized clean database file.`);
        } catch (writeErr: any) {
            console.log(`[FATAL] Failed to restore clean database: ${writeErr.message}`);
        }
        return [];
    }
}

export function atomicWriteTrades(data: Trade[]) {
    try {
        const tmp = TRADES_FILE + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
        fs.renameSync(tmp, TRADES_FILE);
    } catch (e: any) {
        console.log(`[FATAL] Failed to write database atomically: ${e.message}`);
    }
}

export function markTradeSettled(conditionId: string, result?: TradeResult, exitPrice?: number, onPostMortemCallback?: () => void) {
    try {
        const history = safeLoadTrades();
        let changed = false;
        for (const t of history) {
            if (t.conditionId === conditionId && !t.settled) {
                t.settled = true;
                t.settledAt = new Date().toISOString();
                if (result) t.result = result;
                if (exitPrice) t.exitPrice = exitPrice;
                changed = true;
            }
        }
        if (changed) {
            atomicWriteTrades(history);
            const settledCount = history.filter((t: any) => t.settled).length;
            if (settledCount > 0 && settledCount % 10 === 0 && onPostMortemCallback) {
                onPostMortemCallback();
            }
        }
    } catch (e: any) { 
        console.log(`[WARN] Failed to mark trade as settled: ${e.message}`); 
    }
}

export function loadActiveBetsFromHistory(activeBets: Map<string, number>) {
    try {
        const trades = safeLoadTrades();
        let restored = 0;
        const seenIds = new Set<string>();
        for (const t of trades) {
            if (t.settled) continue;
            if (!t.conditionId) continue;
            if (seenIds.has(t.conditionId)) continue;
            seenIds.add(t.conditionId);
            activeBets.set(t.conditionId, new Date(t.timestamp).getTime());
            restored++;
        }
        if (restored > 0) {
            console.log(`[INIT] Restored ${restored} active bets from history.`);
        }
    } catch (e: any) {
        console.log(`[INIT] Error loading history: ${e.message}`);
    }
}

export interface PnLMetrics {
    totalInvested: number;
    grossProfit: number;
    grossLoss: number;
    netPnl: number;
    roi: number;
    wins: number;
    losses: number;
    tps: number;
    total: number;
    winRate: number;
    settledCount: number;
    activeCount: number;
}

export function calculatePnL(trades: Trade[]): PnLMetrics {
    const settled = trades.filter(t => t.settled);
    const active = trades.filter(t => !t.settled);
    let totalInvested = 0;
    let grossProfit = 0;
    let grossLoss = 0;
    let wins = 0;
    let losses = 0;
    let tps = 0;

    for (const t of settled) {
        const entryPrice = t.priceAtEntry || 0;
        const cost = entryPrice * t.size;
        totalInvested += cost;
        
        let payout = 0;
        if (t.result === 'WIN') {
            payout = t.size;
            wins++;
        } else if (t.result === 'TAKEPROFIT') {
            payout = t.size * (t.exitPrice ?? config.trading.takeProfitPrice);
            tps++;
        } else if (t.result === 'LOSS') {
            payout = t.size * (t.exitPrice ?? 0);
            losses++;
        }
        
        const net = payout - cost;
        if (net >= 0) {
            grossProfit += net;
        } else {
            grossLoss += Math.abs(net);
        }
    }

    const netPnl = grossProfit - grossLoss;
    const total = wins + losses + tps;
    const roi = totalInvested > 0 ? (netPnl / totalInvested * 100) : 0;
    const winRate = total > 0 ? ((wins + tps) / total) * 100 : 0;

    return {
        totalInvested,
        grossProfit,
        grossLoss,
        netPnl,
        roi,
        wins,
        losses,
        tps,
        total,
        winRate,
        settledCount: settled.length,
        activeCount: active.length
    };
}
