import { ClobClient } from "@polymarket/clob-client";
import { ethers } from "ethers";
import "dotenv/config";

async function setup() {
    const pk = process.env.PK;

    if (!pk) {
        console.error("Error: PRIVATE_KEY (PK) not found in .env file");
        process.exit(1);
    }

    console.log("Generating/Deriving L2 credentials for Polymarket...");

    const provider = new ethers.providers.JsonRpcProvider("https://polygon-rpc.com");
    const signer = new ethers.Wallet(pk, provider);

    const client = new ClobClient(
        "https://clob.polymarket.com",
        137,
        signer
    );

    try {
        const credentials = await client.createOrDeriveApiKey();

        console.log("\n--- CREDENTIALS GENERATED SUCCESSFULLY ---");
        console.log("Copy these values into your .env file:\n");
        console.log(`POLY_API_KEY=${credentials.key}`);
        console.log(`POLY_API_SECRET=${credentials.secret}`);
        console.log(`POLY_API_PASSPHRASE=${credentials.passphrase}`);
        console.log("\n-----------------------------------------");

    } catch (error) {
        console.error("Error obtaining credentials:", error);
    }
}

setup();
