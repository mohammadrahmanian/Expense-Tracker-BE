import { FastifyInstance } from "fastify";

import {
  createInvestment,
  deleteInvestment,
  editInvestment,
  getInvestment,
  getInvestments,
} from "../controllers/investments";

// Optional price fields shared by create/edit bodies. When unitPriceEur is
// present the trade is a manual entry; otherwise the server fetches the price.
const priceProps = {
  unitPriceEur: { type: "number" },
  unitPriceUsd: { type: "number" },
  unitPriceNative: { type: "number" },
  nativeCurrency: { type: "string" },
  fxRateToEur: { type: "number" },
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
        date: { type: "string" },
        quantity: { type: "number", exclusiveMinimum: 0 },
        fees: { type: "number", minimum: 0 },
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
        date: { type: "string" },
        quantity: { type: "number", exclusiveMinimum: 0 },
        fees: { type: "number", minimum: 0 },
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
