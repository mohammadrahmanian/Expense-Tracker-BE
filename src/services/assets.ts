import { Asset, AssetClass, PrismaClient } from "@prisma/client";

import { AssetRef, getQuote } from "./prices";

export const toAssetRef = (asset: Asset): AssetRef => ({
  id: asset.id,
  provider: asset.provider,
  providerRef: asset.providerRef,
  nativeCurrency: asset.nativeCurrency,
  assetClass: asset.assetClass,
});

export const toAssetDto = (asset: Asset) => ({
  id: asset.id,
  symbol: asset.symbol,
  name: asset.name,
  assetClass: asset.assetClass,
  nativeCurrency: asset.nativeCurrency,
  provider: asset.provider,
  providerRef: asset.providerRef,
  isActive: asset.isActive,
  latestPriceNative:
    asset.latestPriceNative != null ? Number(asset.latestPriceNative) : null,
  latestPriceUsd:
    asset.latestPriceUsd != null ? Number(asset.latestPriceUsd) : null,
  latestPriceEur:
    asset.latestPriceEur != null ? Number(asset.latestPriceEur) : null,
  latestPriceAt: asset.latestPriceAt ? asset.latestPriceAt.toISOString() : null,
});

export const listAssets = async ({
  prisma,
  assetClass,
  query,
}: {
  prisma: PrismaClient;
  assetClass?: AssetClass;
  query?: string;
}) => {
  const assets = await prisma.asset.findMany({
    where: {
      isActive: true,
      ...(assetClass ? { assetClass } : {}),
      ...(query
        ? {
            OR: [
              { symbol: { contains: query, mode: "insensitive" } },
              { name: { contains: query, mode: "insensitive" } },
            ],
          }
        : {}),
    },
    orderBy: [{ assetClass: "asc" }, { symbol: "asc" }],
  });
  return assets.map(toAssetDto);
};

// Hybrid-fetch endpoint backing: returns a suggested price for the asset on the
// given date (historical if past, current otherwise). `available: false` means
// the provider couldn't price it and the user should enter it manually.
export const getAssetQuote = async ({
  prisma,
  id,
  date,
}: {
  prisma: PrismaClient;
  id: string;
  date?: Date;
}) => {
  const asset = await prisma.asset.findUnique({ where: { id } });
  if (!asset || !asset.isActive) return null;

  const quote = await getQuote(toAssetRef(asset), date);
  return {
    assetId: asset.id,
    date: (date ?? new Date()).toISOString(),
    available: quote != null,
    unitPriceNative: quote?.unitPriceNative ?? null,
    nativeCurrency: quote?.nativeCurrency ?? null,
    unitPriceUsd: quote?.unitPriceUsd ?? null,
    unitPriceEur: quote?.unitPriceEur ?? null,
    fxRateToEur: quote?.fxRateToEur ?? null,
    source: quote?.source ?? null,
  };
};
