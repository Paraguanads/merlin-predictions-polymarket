import { calculatePnL, safeLoadTrades } from './trades.js';
import { aiPostMortem } from './ai.js';
import { config } from './config.js';

export interface BotContext {
    lastKnownBalance: number;
    activeBetsSize: number;
    cycleCount: number;
}

export async function handleCommand(text: string, context: BotContext): Promise<string> {
    const cmd = text.trim().split(' ')[0].toLowerCase();

    if (cmd === '/analyze') {
        const history = safeLoadTrades();
        const settled = history.filter(t => t.settled);
        const analysis = await aiPostMortem(settled);
        return `<b>${config.botName} — AI Analysis (${settled.length} trades)</b>\n\n${analysis.substring(0, 3500)}`;
    }

    if (cmd === '/help') {
        return `<b>${config.botName} — Commands</b>\n` +
            `/status — Current balance and status\n` +
            `/trades — Last 10 operations\n` +
            `/pnl — Cumulative profitability\n` +
            `/analyze — AI pattern analysis\n` +
            `/help — This list`;
    }

    if (cmd === '/status') {
        return `<b>${config.botName} — Status</b>\n` +
            `Balance: $${context.lastKnownBalance.toFixed(2)} USDC\n` +
            `Active slots: ${context.activeBetsSize}/${config.trading.maxConcurrentBets}\n` +
            `Cycles: ${context.cycleCount}\n` +
            `Range: ${config.trading.minPrice}-${config.trading.maxPrice}`;
    }

    if (cmd === '/trades') {
        const history = safeLoadTrades();
        const last10 = history.slice(-10).reverse();
        if (!last10.length) {
            return `${config.botName}: No recorded operations.`;
        }
        let msg = `<b>${config.botName} — Last ${last10.length} ops</b>\n`;
        for (const t of last10) {
            const tag = !t.settled ? 'ACTIVE' : t.result === 'WIN' ? 'WIN' : t.result === 'TAKEPROFIT' ? 'TP' : t.result === 'LOSS' ? 'LOSS' : 'CLOSED';
            const cost = (t.priceAtEntry * t.size).toFixed(2);
            msg += `\n[${tag}] ${t.question.substring(0, 38)}\n   ${t.outcome} @ ${(t.priceAtEntry * 100).toFixed(0)}¢ | $${cost}`;
        }
        return msg;
    }

    if (cmd === '/pnl') {
        try {
            const history = safeLoadTrades();
            const metrics = calculatePnL(history);

            return `<b>${config.botName} — P&amp;L</b>\n` +
                `Current balance: $${context.lastKnownBalance.toFixed(2)} USDC\n\n` +
                `Settled: ${metrics.settledCount} | Active: ${metrics.activeCount}\n` +
                `  WIN: ${metrics.wins} | TP: ${metrics.tps} | LOSS: ${metrics.losses}\n` +
                `Win rate: ${metrics.winRate.toFixed(1)}%\n\n` +
                `Gross profit: +$${metrics.grossProfit.toFixed(2)}\n` +
                `Gross loss:  -$${metrics.grossLoss.toFixed(2)}\n` +
                `<b>Net P&amp;L: ${metrics.netPnl >= 0 ? '+' : ''}$${metrics.netPnl.toFixed(2)}</b>\n` +
                `ROI: ${metrics.roi >= 0 ? '+' : ''}${metrics.roi.toFixed(1)}%`;
        } catch (e: any) {
            return `${config.botName}: Error calculating P&L: ${e.message}`;
        }
    }

    return '';
}
