-- CreateEnum
CREATE TYPE "AssetClass" AS ENUM ('CRYPTO', 'ETF', 'COMMODITY');

-- CreateEnum
CREATE TYPE "InvestmentSide" AS ENUM ('BUY', 'SELL');

-- CreateEnum
CREATE TYPE "PriceSource" AS ENUM ('MANUAL', 'PROVIDER');

-- CreateEnum
CREATE TYPE "PriceProvider" AS ENUM ('COINGECKO', 'TWELVE_DATA', 'METALS');

-- CreateTable
CREATE TABLE "Asset" (
    "id" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "assetClass" "AssetClass" NOT NULL,
    "nativeCurrency" TEXT NOT NULL,
    "provider" "PriceProvider" NOT NULL,
    "providerRef" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "latestPriceNative" DECIMAL(24,8),
    "latestPriceUsd" DECIMAL(24,8),
    "latestPriceEur" DECIMAL(24,8),
    "latestPriceAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Asset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InvestmentTransaction" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "side" "InvestmentSide" NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "quantity" DECIMAL(36,18) NOT NULL,
    "unitPriceNative" DECIMAL(24,8) NOT NULL,
    "nativeCurrency" TEXT NOT NULL,
    "unitPriceUsd" DECIMAL(24,8) NOT NULL,
    "unitPriceEur" DECIMAL(24,8) NOT NULL,
    "fxRateToEur" DECIMAL(24,8) NOT NULL,
    "fees" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "priceSource" "PriceSource" NOT NULL,
    "notes" TEXT,
    "idempotencyKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InvestmentTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Asset_assetClass_idx" ON "Asset"("assetClass");

-- CreateIndex
CREATE UNIQUE INDEX "Asset_provider_providerRef_key" ON "Asset"("provider", "providerRef");

-- CreateIndex
CREATE INDEX "InvestmentTransaction_userId_idx" ON "InvestmentTransaction"("userId");

-- CreateIndex
CREATE INDEX "InvestmentTransaction_assetId_idx" ON "InvestmentTransaction"("assetId");

-- CreateIndex
CREATE INDEX "InvestmentTransaction_userId_assetId_date_idx" ON "InvestmentTransaction"("userId", "assetId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "InvestmentTransaction_userId_idempotencyKey_key" ON "InvestmentTransaction"("userId", "idempotencyKey");

-- AddForeignKey
ALTER TABLE "InvestmentTransaction" ADD CONSTRAINT "InvestmentTransaction_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvestmentTransaction" ADD CONSTRAINT "InvestmentTransaction_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "Asset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
