import 'dotenv/config';
import { z } from 'zod';
import { ethers } from 'ethers';

// Custom validator for Ethereum addresses
const ethAddressSchema = z.string().refine((val) => {
    try {
        ethers.utils.getAddress(val);
        return true;
    } catch {
        return false;
    }
}, { message: "Invalid Ethereum Address format" });

const envSchema = z.object({
    DRY_RUN: z.preprocess((val) => val === 'true', z.boolean().default(true)),
    BOT_NAME: z.string().default('Merlin'),
    PK: z.string().optional().default(''),
    FUNDER: z.string().optional().default(''),
    SIGNATURE_TYPE: z.coerce.number().default(2),
    
    POLY_API_KEY: z.string().optional().default(''),
    POLY_API_SECRET: z.string().optional().default(''),
    POLY_API_PASSPHRASE: z.string().optional().default(''),
    
    RELAYER_API_KEY: z.string().optional().default(''),
    RELAYER_KEY_ADDRESS: z.string().optional().default(''),
    
    ANTHROPIC_API_KEY: z.string().optional().default(''),
    
    BET_AMOUNT_USDC: z.coerce.number().positive(),
    BET_PCT: z.coerce.number().min(0).max(1).default(0.10),
    MAX_CONCURRENT_BETS: z.coerce.number().int().positive().default(2),
    
    TIME_WINDOW_MINUTES: z.coerce.number().int().positive().default(120),
    MIN_MINUTES_LEFT: z.coerce.number().positive().default(2),
    MIN_VOLUME: z.coerce.number().nonnegative().default(5000),
    MAX_SPREAD: z.coerce.number().positive().default(0.04),
    
    MIN_PRICE: z.coerce.number().min(0).max(1).default(0.60),
    MAX_PRICE: z.coerce.number().min(0).max(1).default(0.75),
    MIN_PROFIT_PCT: z.coerce.number().min(0).max(1).default(0.06),
    
    BLOCK_OU_MARKETS: z.preprocess((val) => val === 'true', z.boolean().default(true)),
    BLOCK_LIVESPORTS: z.preprocess((val) => val === 'true', z.boolean().default(true)),
    
    STOP_LOSS_PCT: z.coerce.number().min(0).max(1).default(0.40),
    TAKE_PROFIT_PRICE: z.coerce.number().min(0).max(1).default(0.985),
    DRY_RUN_INITIAL_BALANCE: z.coerce.number().positive().default(1000),
    
    USDC_ADDRESS: ethAddressSchema.default('0xc011a7e12a19f7b1f670d46f03b03f3342e82dfb'),
    CTF_ADDRESS: ethAddressSchema.default('0x4d97dcd97ec945f40cf65f87097ace5ea0476045'),
    
    TELEGRAM_TOKEN: z.string().optional().default(''),
    TELEGRAM_CHAT_ID: z.string().optional().default(''),
    
    EXCLUDE_CRYPTO_KEYWORDS: z.string().default('bitcoin,btc,ethereum,eth,crypto,solana,sol,doge,dogecoin,xrp,ripple,bnb,binance,usdt,tether,coin,token,defi,nft,blockchain'),
    EXCLUDE_WEATHER_KEYWORDS: z.string().default('temperature,weather,clima,temperatura,degrees,grados,highest temperature,lowest temperature'),
    EXCLUDE_SHIT_MARKETS_KEYWORDS: z.string().default('china,chinese,csl,super league,shanghai,beijing,guangzhou,shenzhen,chengdu,shandong,zhejiang,meizhou,wuhan,cangzhou,qingdao,nantong,tianjin,henan,valorant,esport,vcl,bo3,league of legends,lol,cs2,cs:go,dota'),
    EXCLUDE_LIVESPORTS_KEYWORDS: z.string().default('win on 2026,win on 2025,end in a draw,both teams to score,total goals,first goal,clean sheet,most corners,most cards,player to score,half time,halftime,full time,fulltime,anytime scorer,leading at,at half,at full'),
    
    POLY_RPC_URL: z.string().optional().default(''),
    POLY_HOST: z.string().default('https://clob.polymarket.com'),
    GAMMA_API: z.string().default('https://gamma-api.polymarket.com/markets'),
    L2_CHAIN_ID: z.coerce.number().int().default(137)
});

// Run parsing validation on process.env
const parsedEnv = envSchema.refine((data) => {
    if (!data.DRY_RUN) {
        return !!data.PK && !!data.FUNDER;
    }
    return true;
}, {
    message: "PK and FUNDER are required when DRY_RUN is false",
    path: ["PK", "FUNDER"]
}).safeParse(process.env);

if (!parsedEnv.success) {
    console.error("❌ Environment configuration error:");
    console.error(JSON.stringify(parsedEnv.error.format(), null, 2));
    process.exit(1);
}

const env = parsedEnv.data;

export const config = {
    dryRun: env.DRY_RUN,
    botName: env.BOT_NAME,
    pk: env.PK,
    funder: env.FUNDER,
    
    apiKeys: {
        anthropic: env.ANTHROPIC_API_KEY,
        relayer: env.RELAYER_API_KEY,
        relayerKeyAddress: env.RELAYER_KEY_ADDRESS,
        poly: {
            key: env.POLY_API_KEY,
            secret: env.POLY_API_SECRET,
            passphrase: env.POLY_API_PASSPHRASE,
            signatureType: env.SIGNATURE_TYPE
        }
    },
    
    trading: {
        betAmountUsdc: env.BET_AMOUNT_USDC,
        timeWindowMinutes: env.TIME_WINDOW_MINUTES,
        maxConcurrentBets: env.MAX_CONCURRENT_BETS,
        maxSpread: env.MAX_SPREAD,
        minPrice: env.MIN_PRICE,
        maxPrice: env.MAX_PRICE,
        betPct: env.BET_PCT,
        minVolume: env.MIN_VOLUME,
        minMinutesLeft: env.MIN_MINUTES_LEFT,
        minProfitPct: env.MIN_PROFIT_PCT,
        stopLossPct: env.STOP_LOSS_PCT,
        takeProfitPrice: env.TAKE_PROFIT_PRICE,
        blockOuMarkets: env.BLOCK_OU_MARKETS,
        blockLiveSports: env.BLOCK_LIVESPORTS,
        dryRunInitialBalance: env.DRY_RUN_INITIAL_BALANCE
    },
    
    addresses: {
        usdc: env.USDC_ADDRESS,
        ctf: env.CTF_ADDRESS
    },
    
    telegram: {
        token: env.TELEGRAM_TOKEN,
        chatId: env.TELEGRAM_CHAT_ID
    },
    
    exclusions: {
        crypto: env.EXCLUDE_CRYPTO_KEYWORDS.split(','),
        weather: env.EXCLUDE_WEATHER_KEYWORDS.split(','),
        shitMarkets: env.EXCLUDE_SHIT_MARKETS_KEYWORDS.split(','),
        liveSports: env.EXCLUDE_LIVESPORTS_KEYWORDS.split(',')
    },
    
    network: {
        rpcUrl: env.POLY_RPC_URL,
        fallbackUrls: [
            'https://polygon-bor-rpc.publicnode.com',
            'https://polygon-rpc.com',
            'https://polygon.llamarpc.com',
            'https://1rpc.io/matic'
        ]
    }
};
