import "./src/instrument";

import FastifyAuth from "@fastify/auth";
import FastifyCookie from "@fastify/cookie";
import FastifyCors from "@fastify/cors";
import FastifyMultipart from "@fastify/multipart";
import FastifySwagger from "@fastify/swagger";
import FastifySwaggerUi from "@fastify/swagger-ui";
import * as Sentry from "@sentry/node";
import Fastify from "fastify";
import FastifyCron from "fastify-cron";

import { verifyTokenPlugin } from "./src/plugins/auth";
import { prismaPlugin } from "./src/plugins/prisma";

import { mcpModule } from "./src/mcp";
import { oauthModule } from "./src/mcp/oauth";

import { assetQuoteSchema, assetSchema } from "./src/schemas/asset";
import { categorySchema } from "./src/schemas/category";
import { errorSchema } from "./src/schemas/error";
import { investmentSchema } from "./src/schemas/investment";
import { transactionSchema } from "./src/schemas/transaction";
import { userSchema } from "./src/schemas/user";

import { createTransactionFromRecurringTransaction } from "./src/jobs/recurring-transactions";
import { refreshInvestmentPrices } from "./src/jobs/investment-prices";
import { assetsRoutes } from "./src/routes/assets";
import { categoriesRoutes } from "./src/routes/categories";
import { dashboardRoutes } from "./src/routes/dashboard";
import { investmentsRoutes } from "./src/routes/investments";
import { recurringTransactionsRoutes } from "./src/routes/recurring-transactions";
import { transactionsRoutes } from "./src/routes/transactions";
import { usersRoutes } from "./src/routes/users";
import { recurringTransactionSchema } from "./src/schemas/recurring-transaction";

const PORT = process.env.PORT || 5000;
const HOST = process.env.HOST || "0.0.0.0";

const API_PREFIX = "/api";

const fastify = Fastify({
  logger: true,
});

fastify.register(FastifyCookie);

Sentry.setupFastifyErrorHandler(fastify);

fastify.register(FastifySwagger, {
  openapi: {
    info: {
      title: "Transaction API",
      description: "API for managing transactions",
      version: "1.0.0",
    },
  },
});

if (!process.env.CORS_ORIGIN) {
  throw new Error("CORS_ORIGIN is not defined in environment variables");
}

const parseCorsOrigin = (
  value: string,
): string | (string | RegExp)[] | RegExp | undefined => {
  const trimmedValue = value.trim();
  const regexMatch = trimmedValue.match(/^\/(.+)\/([gimsuy]*)$/);
  if (regexMatch) {
    const sanitizedFlags = regexMatch[2]?.replace(/[gy]/g, "");
    return new RegExp(regexMatch[1], sanitizedFlags || undefined);
  }
  if (trimmedValue.includes(",")) {
    const origins = trimmedValue
      .split(",")
      .map((origin) => origin.trim())
      .filter((origin) => origin.length > 0)
      .map((origin) => {
        const match = origin.match(/^\/(.+)\/([gimsuy]*)$/);
        if (match) {
          const sanitizedFlags = match[2]?.replace(/[gy]/g, "");
          return new RegExp(match[1], sanitizedFlags || undefined);
        }
        return origin;
      });
    return origins.length > 0 ? origins : undefined;
  }
  return trimmedValue.length > 0 ? trimmedValue : undefined;
};

const corsOrigin = parseCorsOrigin(process.env.CORS_ORIGIN);
if (!corsOrigin) {
  throw new Error("CORS_ORIGIN is empty or contains only whitespace");
}

fastify.register(FastifyCors, {
  origin: corsOrigin,
  methods: ["GET", "POST", "PUT", "DELETE"],
  credentials: true,
  // Mcp-Session-Id is set by @platformatic/mcp on responses and echoed back
  // by clients on subsequent requests; Last-Event-ID is used for SSE resume.
  allowedHeaders: ["Content-Type", "Authorization", "Mcp-Session-Id", "Last-Event-ID"],
  exposedHeaders: ["Mcp-Session-Id"],
});

fastify.register(FastifyMultipart, {
  limits: {
    fileSize: 10 * 1024 * 1024, // 10 MB
    files: 1,
  },
});

fastify.register(prismaPlugin);
fastify.register(verifyTokenPlugin);
fastify.register(FastifyAuth);

fastify.register(FastifySwaggerUi, {
  routePrefix: "/docs",
});

fastify.addSchema(transactionSchema);
fastify.addSchema(recurringTransactionSchema);
fastify.addSchema(categorySchema);
fastify.addSchema(userSchema);
fastify.addSchema(errorSchema);
fastify.addSchema(assetSchema);
fastify.addSchema(assetQuoteSchema);
fastify.addSchema(investmentSchema);

fastify.register(transactionsRoutes, { prefix: API_PREFIX });
fastify.register(recurringTransactionsRoutes, { prefix: API_PREFIX });
fastify.register(categoriesRoutes, { prefix: API_PREFIX });
fastify.register(dashboardRoutes, { prefix: API_PREFIX });
fastify.register(usersRoutes, { prefix: API_PREFIX });
fastify.register(assetsRoutes, { prefix: API_PREFIX });
fastify.register(investmentsRoutes, { prefix: API_PREFIX });

fastify.register(oauthModule);
fastify.register(mcpModule);

const INVESTMENT_PRICE_CRON = process.env.INVESTMENT_PRICE_CRON || "0 * * * *"; // hourly

fastify.register(FastifyCron, {
  jobs: [
    {
      name: "recurring transactions",
      cronTime: "0 0 * * *", // Everyday at midnight UTC

      // Note: the callbacks (onTick & onComplete) take the server
      // as an argument, as opposed to nothing in the node-cron API:
      onTick: async (server) => {
        await createTransactionFromRecurringTransaction({
          prisma: server.prisma,
          log: server.log,
        });
      },
    },
    {
      name: "investment prices",
      cronTime: INVESTMENT_PRICE_CRON,
      onTick: async (server) => {
        try {
          await refreshInvestmentPrices({
            prisma: server.prisma,
            log: server.log,
          });
        } catch (error) {
          Sentry.captureException(error, { tags: { job: "investment-prices" } });
          server.log.error(`Investment price refresh failed: ${String(error)}`);
        }
      },
    },
  ],
});

const start = async () => {
  try {
    // TODO: Add env variable zod validation
    const port = Number(PORT);

    await fastify.listen({ host: HOST, port });
    if (process.env.NODE_ENV === "production") {
      fastify.log.info(`Starting cron jobs...`);
      for (const jobName of ["recurring transactions", "investment prices"]) {
        const job = fastify.cron.getJobByName(jobName);
        if (!job) {
          fastify.log.error(`Cron job "${jobName}" not found; cannot start it`);
          throw new Error(`Cron job "${jobName}" not registered`);
        }
        job.start();
        fastify.log.info(`Cron job "${jobName}" started`);
      }
    }
  } catch (error) {
    fastify.log.error(error);
    process.exit(1);
  }
};

void start();
