import { PrismaClient } from "@prisma/client";

import { captureException } from "@sentry/node";
import { FastifyBaseLogger } from "fastify";
import { toAssetRef } from "../services/assets";
import { refreshAssetPrices } from "../services/prices";

// Cron body: refresh the cached latest price on every active asset. A per-asset
// or per-provider failure is reported to Sentry and skipped so one bad asset or
// down provider never aborts the whole refresh (mirrors the recurring
// transactions job).
export const refreshInvestmentPrices = async ({
  prisma,
  log,
}: {
  prisma: PrismaClient;
  log: FastifyBaseLogger;
}) => {
  const assets = await prisma.asset.findMany({ where: { isActive: true } });
  if (assets.length === 0) return { updated: 0, failed: 0 };

  const failedIds = new Set<string>();
  const prices = await refreshAssetPrices(
    assets.map(toAssetRef),
    (assetId, error) => {
      failedIds.add(assetId);
      captureException(error, { tags: { assetId, job: "investment-prices" } });
      log.error(
        `Failed to fetch price for asset ${assetId}: ${String(error)}`,
      );
    },
  );

  const now = new Date();
  let updated = 0;
  for (const [assetId, price] of prices) {
    try {
      await prisma.asset.update({
        where: { id: assetId },
        data: {
          latestPriceNative: price.native,
          latestPriceUsd: price.usd,
          latestPriceEur: price.eur,
          latestPriceAt: now,
        },
      });
      updated++;
    } catch (error) {
      failedIds.add(assetId);
      captureException(error, { tags: { assetId, job: "investment-prices" } });
      log.error(
        `Failed to persist price for asset ${assetId}: ${String(error)}`,
      );
    }
  }

  log.info(
    `Investment price refresh: ${updated} updated, ${failedIds.size} failed of ${assets.length} assets`,
  );
  return { updated, failed: failedIds.size };
};
