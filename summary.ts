import fs from 'fs';
import { calculatePnL, PnLMetrics, REAL_TRADES_FILE, DRY_TRADES_FILE } from './trades.js';

async function runSummary() {
    console.log('--- 📊 MERLIN — PERFORMANCE SUMMARY ---\n');

    let trades: any[] = [];

    if (fs.existsSync(REAL_TRADES_FILE)) {
        try {
            const raw = fs.readFileSync(REAL_TRADES_FILE, 'utf-8').trim();
            if (raw && raw !== '[]' && raw !== '') {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) trades = trades.concat(parsed);
            }
        } catch (e) { }
    }

    if (fs.existsSync(DRY_TRADES_FILE)) {
        try {
            const raw = fs.readFileSync(DRY_TRADES_FILE, 'utf-8').trim();
            if (raw && raw !== '[]' && raw !== '') {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) {
                    const marked = parsed.map(t => ({ ...t, dryRun: true }));
                    trades = trades.concat(marked);
                }
            }
        } catch (e) { }
    }

    if (trades.length === 0) { 
        console.log('[WARN] Empty history. No trade files found.'); 
        return; 
    }

    console.log(`[INFO] Analyzing ${trades.length} operations...\n`);

    const realTrades = trades.filter(t => !t.dryRun);
    const dryTrades = trades.filter(t => t.dryRun);

    const printSection = (title: string, metrics: PnLMetrics) => {
        const totalTrades = metrics.wins + metrics.losses + metrics.tps + metrics.activeCount;
        const winRateStr = metrics.total > 0 ? `${metrics.winRate.toFixed(1)}%` : '—';
        
        console.log(`\n═════════ 📊 SECTION: ${title.toUpperCase()} ═════════`);
        console.log(`📊  Trades:      ${totalTrades} total | ${metrics.settledCount} closed | ${metrics.activeCount} pending`);
        console.log(`🎯  Win rate:    ${winRateStr}  (${metrics.wins}W / ${metrics.losses}L / ${metrics.tps}TP)`);
        console.log(`💰  Profit:      +$${metrics.grossProfit.toFixed(4)} USDC`);
        console.log(`🔴  Loss:        -$${metrics.grossLoss.toFixed(4)} USDC`);
        console.log(`💵  NET P&L:     ${metrics.netPnl >= 0 ? '+' : ''}$${metrics.netPnl.toFixed(4)} USDC`);
        console.log(`📈  ROI:         ${metrics.roi.toFixed(2)}%`);
        console.log(`═════════════════════════════════════════════`);
    };

    if (realTrades.length > 0) {
        const realMetrics = calculatePnL(realTrades);
        printSection("real trades", realMetrics);
    }
    if (dryTrades.length > 0) {
        const dryMetrics = calculatePnL(dryTrades);
        printSection("simulation (dry run)", dryMetrics);
    }
}

runSummary();
