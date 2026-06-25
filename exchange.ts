import { ClobClient } from '@polymarket/clob-client';
import { RelayClient, RelayerTxType } from '@polymarket/builder-relayer-client';
import { ethers } from 'ethers';
import axios from 'axios';
import { config } from './config.js';

if (!config.dryRun) {
    if (!config.pk) throw new Error("Missing PK in .env for REAL mode!");
    if (!config.funder) throw new Error("Missing FUNDER in .env for REAL mode!");
}

const RPC_URLS = [config.network.rpcUrl, ...config.network.fallbackUrls].filter(Boolean) as string[];

export const provider = new ethers.providers.FallbackProvider(
    RPC_URLS.map((url, i) => ({
        provider: new ethers.providers.StaticJsonRpcProvider(url, { chainId: 137, name: 'matic' }),
        priority: i + 1,
        stallTimeout: 2500,
        weight: 1,
    })),
    1
);

const isValidPrivateKey = (pk: string) => {
    try {
        const clean = pk.startsWith('0x') ? pk.substring(2) : pk;
        return clean.length === 64 && /^[0-9a-fA-F]+$/.test(clean);
    } catch {
        return false;
    }
};

export let signer: ethers.Wallet;
if (config.dryRun && (!config.pk || !isValidPrivateKey(config.pk))) {
    signer = ethers.Wallet.createRandom().connect(provider);
} else {
    signer = new ethers.Wallet(config.pk, provider);
}

export const client = new ClobClient(
    'https://clob.polymarket.com', 
    137, 
    signer, 
    { 
        key: config.apiKeys.poly.key, 
        secret: config.apiKeys.poly.secret, 
        passphrase: config.apiKeys.poly.passphrase 
    }, 
    config.apiKeys.poly.signatureType as any, 
    config.funder || signer.address
);

export const userAddress = config.dryRun ? signer.address : (config.funder || signer.address);

const relayerKeyAddress = config.apiKeys.relayerKeyAddress || userAddress;
export const relayClient = new RelayClient('https://relayer-v2.polymarket.com/', 137, signer, undefined, RelayerTxType.SAFE);
(relayClient.httpClient.instance.defaults.headers.common as any)['RELAYER_API_KEY'] = config.apiKeys.relayer;
(relayClient.httpClient.instance.defaults.headers.common as any)['RELAYER_API_KEY_ADDRESS'] = relayerKeyAddress;

export const CTF_IFACE = new ethers.utils.Interface([
    'function redeemPositions(address collateralToken, bytes32 parentCollectionId, bytes32 conditionId, uint256[] indexSets) external'
]);

export async function getMarketStatus(marketId: string) {
    try {
        const r = await axios.get(`https://gamma-api.polymarket.com/markets?id=${marketId}`, { timeout: 8000 });
        return r.data;
    } catch { return null; }
}

export interface BookHealth {
    ok: boolean;
    reason: string;
    bestAsk: number;
    bestBid: number;
    spread: number;
    askDepthUSDC: number;
    bidDepthUSDC: number;
}

export function analyzeBook(book: any, requiredCostUSDC: number, marketPrice: number): BookHealth {
    const bids = book?.bids || [];
    const asks = book?.asks || [];
    const bestBid = bids.length ? Math.max(...bids.map((b: any) => parseFloat(b.price))) : 0;
    const bestAsk = asks.length ? Math.min(...asks.map((a: any) => parseFloat(a.price))) : 1;
    const spread = (bestBid > 0 && bestAsk < 1) ? bestAsk - bestBid : 999;

    const askDepthUSDC = asks
        .filter((a: any) => parseFloat(a.price) <= bestAsk + 0.03)
        .reduce((s: number, a: any) => s + parseFloat(a.size) * parseFloat(a.price), 0);

    const bidDepthUSDC = bids
        .filter((b: any) => parseFloat(b.price) >= bestBid - 0.05)
        .reduce((s: number, b: any) => s + parseFloat(b.size) * parseFloat(b.price), 0);

    const fail = (reason: string): BookHealth => ({ ok: false, reason, bestAsk, bestBid, spread, askDepthUSDC, bidDepthUSDC });

    if (spread > config.trading.maxSpread)
        return fail(`Spread ${spread.toFixed(3)} > ${config.trading.maxSpread}`);

    if (askDepthUSDC < requiredCostUSDC * 0.75)
        return fail(`Insufficient liquidity: $${askDepthUSDC.toFixed(2)} available, need $${requiredCostUSDC.toFixed(2)}`);

    if (askDepthUSDC + bidDepthUSDC < 15)
        return fail(`Ghost market: total depth $${(askDepthUSDC + bidDepthUSDC).toFixed(2)} — potential manipulation`);

    if (Math.abs(bestAsk - marketPrice) > 0.10)
        return fail(`Divergent ask: ask=${bestAsk.toFixed(3)} vs price=${marketPrice.toFixed(3)} — potential trap`);

    return { ok: true, reason: 'OK', bestAsk, bestBid, spread, askDepthUSDC, bidDepthUSDC };
}

export async function cancelStaleOpenOrders() {
    if (config.dryRun) return;
    try {
        const openOrders = await client.getOpenOrders();
        if (!openOrders || openOrders.length === 0) return;
        const now = Date.now();
        const staleOrderHashes: string[] = [];
        for (const order of openOrders as any[]) {
            const createdAtStr = order.created_at || order.createdAt;
            if (!createdAtStr) continue;
            const createdAt = new Date(createdAtStr).getTime();
            if (now - createdAt > 5 * 60 * 1000) {
                console.log(`[SAFETY] Identified stale order: ${order.id} (created ${((now - createdAt) / 1000).toFixed(0)}s ago)`);
                staleOrderHashes.push(order.id);
            }
        }
        if (staleOrderHashes.length > 0) {
            console.log(`[SAFETY] Canceling ${staleOrderHashes.length} stale orders...`);
            await client.cancelOrders(staleOrderHashes);
            console.log(`[SAFETY] Cancellation sent successfully.`);
        }
    } catch (e: any) {
        console.log(`[SAFETY] Error in cancelStaleOpenOrders: ${e.message}`);
    }
}
