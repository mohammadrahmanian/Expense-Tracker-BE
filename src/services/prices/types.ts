export type AssetRef = {
  id: string;
  provider: "COINGECKO" | "TWELVE_DATA" | "METALS" | "YAHOO";
  providerRef: string;
  nativeCurrency: string;
  assetClass: "CRYPTO" | "ETF" | "COMMODITY";
};

export type NativePrice = {
  priceNative: number;
  currency: string;
  priceUsd?: number;
  priceEur?: number;
};

export type PriceQuote = {
  unitPriceNative: number;
  nativeCurrency: string;
  unitPriceUsd: number;
  unitPriceEur: number;
  fxRateToEur: number;
  source: "PROVIDER";
};

export type PriceErrorHandler = (assetId: string, error: unknown) => void;

export interface PriceProviderClient {
  getPrice(asset: AssetRef, date?: Date): Promise<NativePrice | null>;
  getCurrentPrices(
    assets: AssetRef[],
    onError?: PriceErrorHandler,
  ): Promise<Map<string, NativePrice>>;
  isConfigured?(): boolean;
}
