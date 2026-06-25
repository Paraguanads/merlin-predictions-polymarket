import Anthropic from '@anthropic-ai/sdk';
import axios from 'axios';
import { config } from './config.js';

const haikuCache = new Map<string, boolean>();
const newsCheckCache = new Map<string, boolean>();

const anthropic = config.apiKeys.anthropic ? new Anthropic({ apiKey: config.apiKeys.anthropic }) : null;

export function clearAiCaches() {
    haikuCache.clear();
    newsCheckCache.clear();
    console.log("[CACHE] AI Caches cleared");
}

export async function haikuFilter(markets: any[]): Promise<Set<string>> {
    if (!anthropic || markets.length === 0) return new Set();

    const toEvaluate = markets.filter(m => !haikuCache.has(m.conditionId)).slice(0, 30);

    if (toEvaluate.length > 0) {
        const numbered = toEvaluate.map((m, i) => `${i}: ${m.question}`).join('\n');
        try {
            const response = await anthropic.messages.create({
                model: 'claude-haiku-4-5',
                max_tokens: 256,
                messages: [{
                    role: 'user',
                    content: `You filter prediction markets for automated betting. Flag markets to SKIP if their YES/NO outcome is ambiguous, compound ("A or B"), conditional ("if X then Y"), or otherwise linguistically tricky.\n\nMarkets:\n${numbered}\n\nRespond with ONLY a JSON array of indices to skip (e.g. [0,2]). If none, respond [].`
                }]
            });
            const text = response.content[0].type === 'text' ? response.content[0].text : '[]';
            const match = text.match(/\[[\d,\s]*\]/);
            const skipIndices: number[] = match ? JSON.parse(match[0]) : [];
            for (let i = 0; i < toEvaluate.length; i++) {
                haikuCache.set(toEvaluate[i].conditionId, skipIndices.includes(i));
            }
            if (skipIndices.length > 0) {
                const titles = skipIndices.map(i => toEvaluate[i]?.question?.substring(0, 45)).join(' | ');
                console.log(`[HAIKU] Skipped ${skipIndices.length}/${toEvaluate.length}: ${titles}`);
            } else {
                console.log(`[HAIKU] ${toEvaluate.length} markets OK`);
            }
        } catch (e: any) {
            console.log(`[HAIKU] Error: ${e.message} — continuing without filter`);
        }
    }

    return new Set(markets.filter(m => haikuCache.get(m.conditionId)).map(m => m.conditionId));
}

export async function newsCheck(question: string, conditionId: string): Promise<boolean> {
    if (!anthropic) return true;
    if (newsCheckCache.has(conditionId)) return newsCheckCache.get(conditionId)!;

    try {
        const query = encodeURIComponent(question.substring(0, 80));
        const rssResp = await axios.get(
            `https://news.google.com/rss/search?q=${query}&hl=en-US&gl=US&ceid=US:en`,
            { 
                headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36' },
                timeout: 5000 
            }
        );
        const rssText: string = rssResp.data;
        const rawTitles = rssText.match(/<title>(.*?)<\/title>/g) || [];
        const headlines = rawTitles
            .slice(1, 6)
            .map(t => t.replace(/<\/?title>/g, '').replace(/<!\[CDATA\[|\]\]>/g, '').trim())
            .filter(Boolean);

        if (headlines.length === 0) { 
            newsCheckCache.set(conditionId, true); 
            return true; 
        }

        const today = new Date().toISOString().split('T')[0];
        const response = await anthropic.messages.create({
            model: 'claude-haiku-4-5',
            max_tokens: 80,
            messages: [{
                role: 'user',
                content: `Today is ${today}. Market closing soon: "${question}"\n\nRecent headlines:\n${headlines.join('\n')}\n\nDo any of these headlines (if recent and relevant) suggest the favored outcome is ALREADY decided against the bet? Ignore old or unrelated news. Reply SAFE or SKIP: [reason].`
            }]
        });
        const text = response.content[0].type === 'text' ? response.content[0].text.trim() : 'SAFE';
        const safe = !text.startsWith('SKIP');
        newsCheckCache.set(conditionId, safe);
        if (!safe) console.log(`[NEWS] Skipped: ${text}`);
        else console.log(`[NEWS] OK — ${headlines[0]?.substring(0, 60)}`);
        return safe;
    } catch (e: any) {
        console.log(`[NEWS] Error: ${e.message} — continuing`);
        if (e.response?.status === 429) {
            console.log(`[NEWS] [WARNING] Google News Rate limit. Skipping market for safety.`);
            return false;
        }
        return true;
    }
}

export async function aiPostMortem(settledTrades: any[]): Promise<string> {
    if (!anthropic) { 
        return "ANTHROPIC_API_KEY is not configured."; 
    }
    if (settledTrades.length < 5) { 
        return `Need at least 5 settled trades to analyze (you have ${settledTrades.length}).`; 
    }

    const summary = settledTrades.slice(-50).map(t =>
        `[${t.result}] "${t.question?.substring(0, 55)}" | ${t.outcome} @ ${(t.priceAtEntry * 100).toFixed(0)}¢ | r/min:${t.retPerMin?.toFixed(3) || '?'}`
    ).join('\n');

    try {
        const response = await anthropic.messages.create({
            model: 'claude-haiku-4-5',
            max_tokens: 600,
            messages: [{
                role: 'user',
                content: `Analyze these prediction market results and find patterns that distinguish wins from losses. Focus on: price ranges, market types, return/minute ratios, timing. Give 3-5 concrete actionable insights in English.\n\nTrades:\n${summary}`
            }]
        });
        return response.content[0].type === 'text' ? response.content[0].text : 'No analysis available.';
    } catch (e: any) {
        return `Analysis error: ${e.message}`;
    }
}
