import { AssetClass, Prisma, PrismaClient } from "@prisma/client";

// Standalone, idempotent seed for the global (shared) asset catalog. Assets are
// not per-user. Each deployment runs this after the migrations. Existing assets are
// matched by (symbol, assetClass) so re-running is safe and re-pointing an
// asset to a different price provider updates the row in place, keeping its id
// (and any transactions referencing it) stable. isActive is left alone, so an
// asset that was disabled in the database stays disabled.
//
//   npm run db:seed:assets

const prisma = new PrismaClient();

type SeedAsset = {
  symbol: string;
  name: string;
  assetClass: AssetClass;
  nativeCurrency: string;
  provider: Prisma.AssetCreateInput["provider"];
  providerRef: string;
};

const assets: SeedAsset[] = [
  // Crypto — CoinGecko coin ids; quoted in USD (EUR fetched alongside).
  { symbol: "BTC", name: "Bitcoin", assetClass: "CRYPTO", nativeCurrency: "USD", provider: "COINGECKO", providerRef: "bitcoin" },
  { symbol: "ETH", name: "Ethereum", assetClass: "CRYPTO", nativeCurrency: "USD", provider: "COINGECKO", providerRef: "ethereum" },
  { symbol: "SOL", name: "Solana", assetClass: "CRYPTO", nativeCurrency: "USD", provider: "COINGECKO", providerRef: "solana" },

  // ETFs — EU-listed ones via Yahoo Finance (keyless; Yahoo symbol includes the
  // exchange suffix), US-listed via Twelve Data. nativeCurrency = listing currency.
  { symbol: "VWCE", name: "Vanguard FTSE All-World UCITS ETF", assetClass: "ETF", nativeCurrency: "EUR", provider: "YAHOO", providerRef: "VWCE.DE" },
  { symbol: "IWDA", name: "iShares Core MSCI World UCITS ETF", assetClass: "ETF", nativeCurrency: "EUR", provider: "YAHOO", providerRef: "IWDA.AS" },
  { symbol: "SPY", name: "SPDR S&P 500 ETF Trust", assetClass: "ETF", nativeCurrency: "USD", provider: "TWELVE_DATA", providerRef: "SPY" },

  // Commodities — metals.dev metal names; USD per troy ounce.
  { symbol: "XAU", name: "Gold (troy ounce)", assetClass: "COMMODITY", nativeCurrency: "USD", provider: "METALS", providerRef: "gold" },
  { symbol: "XAG", name: "Silver (troy ounce)", assetClass: "COMMODITY", nativeCurrency: "USD", provider: "METALS", providerRef: "silver" },
];

async function main() {
  for (const asset of assets) {
    const existing = await prisma.asset.findFirst({
      where: { symbol: asset.symbol, assetClass: asset.assetClass },
    });
    if (existing) {
      await prisma.asset.update({
        where: { id: existing.id },
        data: asset,
      });
    } else {
      await prisma.asset.create({ data: asset });
    }
  }
  const total = await prisma.asset.count();
  console.log(`Seeded ${assets.length} assets. Total assets in DB: ${total}`);
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (error) => {
    console.error(error);
    await prisma.$disconnect();
    process.exit(1);
  });
