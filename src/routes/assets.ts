import { FastifyInstance } from "fastify";

import { getAssetQuoteHandler, getAssets } from "../controllers/assets";
import { dateSchema } from "../schemas/date";

const getAssetsOpts = {
  schema: {
    querystring: {
      type: "object",
      properties: {
        assetClass: {
          type: "string",
          enum: ["CRYPTO", "ETF", "COMMODITY"],
        },
        query: { type: "string" },
      },
    },
    response: {
      200: {
        type: "object",
        properties: {
          count: { type: "number" },
          items: { type: "array", items: { $ref: "assetSchema#" } },
        },
      },
      500: { $ref: "errorSchema#" },
    },
  },
  handler: getAssets,
};

const getAssetQuoteOpts = {
  schema: {
    params: {
      type: "object",
      properties: { id: { type: "string" } },
    },
    querystring: {
      type: "object",
      properties: {
        date: dateSchema,
      },
    },
    response: {
      200: { $ref: "assetQuoteSchema#" },
      400: { $ref: "errorSchema#" },
      404: { $ref: "errorSchema#" },
      500: { $ref: "errorSchema#" },
    },
  },
  handler: getAssetQuoteHandler,
};

export const assetsRoutes = (fastify: FastifyInstance, options, done) => {
  fastify.get("/assets", {
    ...getAssetsOpts,
    preHandler: fastify.auth([fastify.verifyToken]),
  });

  fastify.get("/assets/:id/quote", {
    ...getAssetQuoteOpts,
    preHandler: fastify.auth([fastify.verifyToken]),
  });

  done();
};
