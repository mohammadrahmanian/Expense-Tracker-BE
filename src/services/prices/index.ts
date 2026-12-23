import { captureException } from "@sentry/node";

import { coingeckoProvider } from "./coingecko";
import { toUsdEur } from "./fx";
import { metalsProvider } from "./metals";
import { stocksProvider } from "./stocks";
import { yahooProvider } from "./yahoo";
import {
  AssetRef,
  NativePrice,
  PriceErrorHandler,
  PriceProviderClient,
  PriceQuote,
} from "./types";

export type { AssetRef, PriceQuote } from "./types";

const providers: Record<AssetRef["provider"], PriceProviderClient> = {
  COINGECKO: coingeckoProvider,
  TWELVE_DATA: stocksProvider,
  METALS: metalsProvider,
  YAHOO: yahooProvider,
};

const normalize = async (
  native: NativePrice,
  date?: Date,
): Promise<PriceQuote> => {
  let priceUsd = native.priceUsd;
  let priceEur = native.priceEur;
  let fxRateToEur: number;

  if (priceUsd !== undefined && priceEur !== undefined) {
    fxRateToEur = priceEur / native.priceNative;
  } else {
    const conv = await toUsdEur(native.priceNative, native.currency, date);
    priceUsd = conv.priceUsd;
    priceEur = conv.priceEur;
    fxRateToEur = conv.fxRateToEur;
  }

  return {
    unitPriceNative: native.priceNative,
    nativeCurrency: native.currency,
    unitPriceUsd: priceUsd,
    unitPriceEur: priceEur,
    fxRateToEur,
    source: "PROVIDER",
  };
};

export const getQuote = async (
  asset: AssetRef,
  date?: Date,
): Promise<PriceQuote | null> => {
  try {
    const native = await providers[asset.provider].getPrice(asset, date);
    if (!native) return null;
    return await normalize(native, date);
  } catch (error) {
    captureException(error, {
      level: "warning",
      tags: { assetId: asset.id, provider: asset.provider },
    });
    return null;
  }
};

export type LatestPrice = { native: number; usd: number; eur: number };

export const refreshAssetPrices = async (
  assets: AssetRef[],
  onError?: PriceErrorHandler,
): Promise<Map<string, LatestPrice>> => {
  const result = new Map<string, LatestPrice>();
  const failed = new Set<string>();
  const reportError: PriceErrorHandler = (assetId, error) => {
    failed.add(assetId);
    onError?.(assetId, error);
  };

  const byProvider = new Map<AssetRef["provider"], AssetRef[]>();
  for (const asset of assets) {
    const list = byProvider.get(asset.provider) ?? [];
    list.push(asset);
    byProvider.set(asset.provider, list);
  }

  for (const [providerName, list] of byProvider) {
    const provider = providers[providerName];
    // A missing API key is a supported setup (manual entry), not a failure.
    if (provider.isConfigured?.() === false) continue;

    let natives: Map<string, NativePrice>;
    try {
      natives = await provider.getCurrentPrices(list, reportError);
    } catch (error) {
      for (const asset of list) reportError(asset.id, error);
      continue;
    }
    for (const asset of list) {
      const native = natives.get(asset.id);
      if (!native) {
        if (!failed.has(asset.id)) {
          reportError(asset.id, new Error(`${providerName} returned no price`));
        }
        continue;
      }
      try {
        const quote = await normalize(native);
        result.set(asset.id, {
          native: quote.unitPriceNative,
          usd: quote.unitPriceUsd,
          eur: quote.unitPriceEur,
        });
      } catch (error) {
        reportError(asset.id, error);
      }
    }
  }

  return result;
};
