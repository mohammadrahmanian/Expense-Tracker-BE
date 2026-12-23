import { PrismaClient } from "@prisma/client";
import { refreshAssetPrices, type AssetRef } from "./src/services/prices/index";

const prisma = new PrismaClient();
const assets = await prisma.asset.findMany({ where: { provider: "YAHOO" } });
const refs: AssetRef[] = assets.map((a) => ({
  id: a.id,
  provider: a.provider as AssetRef["provider"],
  providerRef: a.providerRef,
  nativeCurrency: a.nativeCurrency,
  assetClass: a.assetClass,
}));
const refreshed = await refreshAssetPrices(refs, (id, err) =>
  console.log("refresh error", id, String(err)),
);
for (const [id, price] of refreshed) {
  const a = assets.find((x) => x.id === id)!;
  console.log(`${a.symbol}: native=${price.native} usd=${price.usd.toFixed(2)} eur=${price.eur.toFixed(2)}`);
}
await prisma.$disconnect();
