// Price provider registry + normalization. This is the only entry point the
// rest of the app uses: getQuote (create flow + /assets/:id/quote) and
// refreshAssetPrices (cron). Providers are swappable behind AssetRef["provider"].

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

// Turn a native price into native + USD + EUR. If the provider already gave us
// USD and EUR (crypto), derive the rate from them; otherwise call FX.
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

// Current (or historical, if date given) normalized quote for one asset.
// Returns null when the provider can't price it — a missing key, an unsupported
// historical date, or any provider/network error. The caller falls back to
// manual entry, so a fetch failure must never throw here.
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

// Batch current-price refresh for the cron job. Groups by provider (one call
// per provider where supported), then normalizes each. A provider or per-asset
// failure is reported via onError and skipped, never thrown — one bad asset
// must not abort the whole refresh.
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
