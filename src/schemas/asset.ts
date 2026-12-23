export const assetSchema = {
  $id: "assetSchema",
  type: "object",
  properties: {
    id: { type: "string" },
    symbol: { type: "string" },
    name: { type: "string" },
    assetClass: { type: "string", enum: ["CRYPTO", "ETF", "COMMODITY"] },
    nativeCurrency: { type: "string" },
    provider: {
      type: "string",
      enum: ["COINGECKO", "TWELVE_DATA", "METALS", "YAHOO"],
    },
    providerRef: { type: "string" },
    isActive: { type: "boolean" },
    latestPriceNative: { type: ["number", "null"] },
    latestPriceUsd: { type: ["number", "null"] },
    latestPriceEur: { type: ["number", "null"] },
    latestPriceAt: { type: ["string", "null"] },
  },
};

// Response for GET /assets/:id/quote — a suggested price the client can accept
// or override before creating an investment.
export const assetQuoteSchema = {
  $id: "assetQuoteSchema",
  type: "object",
  properties: {
    assetId: { type: "string" },
    date: { type: "string" },
    available: { type: "boolean" },
    unitPriceNative: { type: ["number", "null"] },
    nativeCurrency: { type: ["string", "null"] },
    unitPriceUsd: { type: ["number", "null"] },
    unitPriceEur: { type: ["number", "null"] },
    fxRateToEur: { type: ["number", "null"] },
    source: { type: ["string", "null"], enum: ["PROVIDER", null] },
  },
};
