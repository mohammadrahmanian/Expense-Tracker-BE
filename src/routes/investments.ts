import { FastifyInstance } from "fastify";

import {
  createInvestment,
  deleteInvestment,
  editInvestment,
  getInvestment,
  getInvestments,
} from "../controllers/investments";

// The limits match the database columns: a smaller value would be stored as 0,
// and a larger one would overflow. They also reject null, which Fastify turns
// into 0 before it validates.
const price = { type: "number", minimum: 1e-8, maximum: 1e12 };
const quantity = { type: "number", minimum: 1e-18, maximum: 1e15 };
const fees = { type: "number", minimum: 0, maximum: 1e12 };
const date = {
  type: "string",
  anyOf: [
    { type: "string", format: "date" },
    { type: "string", format: "date-time" },
  ],
};

// Optional price fields shared by create/edit bodies. When unitPriceEur is
// present the trade is a manual entry; otherwise the server fetches the price.
const priceProps = {
  unitPriceEur: price,
  unitPriceUsd: price,
  unitPriceNative: price,
  nativeCurrency: { type: "string", pattern: "^[A-Z]{3}$" },
  fxRateToEur: price,
};

const getInvestmentsOpts = {
  schema: {
    querystring: {
      type: "object",
      properties: {
        limit: { type: "number", minimum: 1, default: 50 },
        offset: { type: "number", minimum: 0, default: 0 },
        assetId: { type: "string" },
        assetClass: { type: "string", enum: ["CRYPTO", "ETF", "COMMODITY"] },
        side: { type: "string", enum: ["BUY", "SELL"] },
        fromDate: { type: "string", format: "date-time" },
        toDate: { type: "string", format: "date-time" },
      },
    },
    response: {
      200: {
        type: "object",
        properties: {
          total: { type: "number" },
          count: { type: "number" },
          items: { type: "array", items: { $ref: "investmentSchema#" } },
        },
      },
      400: { $ref: "errorSchema#" },
      500: { $ref: "errorSchema#" },
    },
  },
  handler: getInvestments,
};

const getInvestmentOpts = {
  schema: {
    params: { type: "object", properties: { id: { type: "string" } } },
    response: {
      200: { $ref: "investmentSchema#" },
      404: { $ref: "errorSchema#" },
      500: { $ref: "errorSchema#" },
    },
  },
  handler: getInvestment,
};

const createInvestmentOpts = {
  schema: {
    body: {
      type: "object",
      required: ["assetId", "side", "date", "quantity"],
      properties: {
        assetId: { type: "string" },
        side: { type: "string", enum: ["BUY", "SELL"] },
        date,
        quantity,
        fees,
        notes: { type: "string" },
        ...priceProps,
      },
    },
    response: {
      201: { $ref: "investmentSchema#" },
      400: { $ref: "errorSchema#" },
      500: { $ref: "errorSchema#" },
    },
  },
  handler: createInvestment,
};

const editInvestmentOpts = {
  schema: {
    params: { type: "object", properties: { id: { type: "string" } } },
    body: {
      type: "object",
      properties: {
        date,
        quantity,
        fees,
        notes: { type: "string" },
        ...priceProps,
      },
    },
    response: {
      200: { $ref: "investmentSchema#" },
      400: { $ref: "errorSchema#" },
      404: { $ref: "errorSchema#" },
      500: { $ref: "errorSchema#" },
    },
  },
  handler: editInvestment,
};

const deleteInvestmentOpts = {
  schema: {
    params: { type: "object", properties: { id: { type: "string" } } },
    response: {
      204: { type: "null" },
      400: { $ref: "errorSchema#" },
      404: { $ref: "errorSchema#" },
      500: { $ref: "errorSchema#" },
    },
  },
  handler: deleteInvestment,
};

export const investmentsRoutes = (
  fastify: FastifyInstance,
  options,
  done,
) => {
  fastify.get("/investments", {
    ...getInvestmentsOpts,
    preHandler: fastify.auth([fastify.verifyToken]),
  });

  fastify.get("/investments/:id", {
    ...getInvestmentOpts,
    preHandler: fastify.auth([fastify.verifyToken]),
  });

  fastify.post("/investments", {
    ...createInvestmentOpts,
    preHandler: fastify.auth([fastify.verifyToken]),
  });

  fastify.put("/investments/:id", {
    ...editInvestmentOpts,
    preHandler: fastify.auth([fastify.verifyToken]),
  });

  fastify.delete("/investments/:id", {
    ...deleteInvestmentOpts,
    preHandler: fastify.auth([fastify.verifyToken]),
  });

  done();
};
