import axios from 'axios';
import { config } from './config.js';

let telegramOffset = 0;

export async function notify(msg: string) {
    if (!config.telegram.token || !config.telegram.chatId) return;
    try {
        await axios.post(
            `https://api.telegram.org/bot${config.telegram.token}/sendMessage`,
            { chat_id: config.telegram.chatId, text: msg, parse_mode: 'HTML' },
            { timeout: 5000 }
        );
    } catch (e: any) {
        console.log(`[TELEGRAM] Error: ${e.message}`);
    }
}

export async function pollTelegram(
    handleCommandCallback: (text: string) => Promise<void>
) {
    if (!config.telegram.token || !config.telegram.chatId) return;
    try {
        const resp = await axios.get(
            `https://api.telegram.org/bot${config.telegram.token}/getUpdates`,
            { params: { offset: telegramOffset, timeout: 10, allowed_updates: ['message'] }, timeout: 15000 }
        );
        const updates: any[] = resp.data?.result || [];
        for (const update of updates) {
            telegramOffset = update.update_id + 1;
            const text = update.message?.text || '';
            const chatId = String(update.message?.chat?.id || '');
            if (chatId !== config.telegram.chatId) continue;
            if (text.startsWith('/')) {
                await handleCommandCallback(text);
            }
        }
    } catch (e: any) {
        console.log(`[TELEGRAM] Poll error: ${e.message}`);
    }
    setTimeout(() => pollTelegram(handleCommandCallback), 3000);
}

export function initTelegramOffset() {
    if (!config.telegram.token || !config.telegram.chatId) return;
    axios.get(`https://api.telegram.org/bot${config.telegram.token}/getUpdates`, { params: { limit: 1 }, timeout: 5000 })
        .then(r => { 
            const u = r.data?.result; 
            if (u?.length) telegramOffset = u[u.length - 1].update_id + 1; 
        })
        .catch(() => { });
}
export { telegramOffset };
