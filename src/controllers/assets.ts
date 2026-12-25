import { AssetClass } from "@prisma/client";
import { captureException } from "@sentry/node";
import { FastifyReply, FastifyRequest } from "fastify";

import { getAssetQuote, listAssets } from "../services/assets";
import { isInFuture } from "../services/prices/util";

export const getAssets = async (
  req: FastifyRequest<{
    Querystring: { assetClass?: AssetClass; query?: string };
  }>,
  reply: FastifyReply,
) => {
  const { server } = req;
  const { assetClass, query } = req.query;
  try {
    const assets = await listAssets({
      prisma: server.prisma,
      assetClass,
      query,
    });
    return reply.send({ items: assets, count: assets.length });
  } catch (error) {
    server.log.error(error, "Error listing assets");
    captureException(error);
    return reply.code(500).send({ error: "Internal Server Error" });
  }
};

export const getAssetQuoteHandler = async (
  req: FastifyRequest<{ Params: { id: string }; Querystring: { date?: string } }>,
  reply: FastifyReply,
) => {
  const { id } = req.params;
  const { date } = req.query;
  const { server } = req;

  let parsedDate: Date | undefined;
  if (date) {
    parsedDate = new Date(date);
    if (isNaN(parsedDate.getTime())) {
      return reply
        .code(400)
        .send({ error: "Bad Request", message: "Invalid date format" });
    }
    if (isInFuture(parsedDate)) {
      return reply.code(400).send({
        error: "Bad Request",
        message: "date must not be in the future",
      });
    }
  }

  try {
    const quote = await getAssetQuote({
      prisma: server.prisma,
      id,
      date: parsedDate,
    });
    if (!quote) {
      return reply.code(404).send({
        error: "Not Found",
        message: `Asset with id ${id} not found`,
        statusCode: 404,
      });
    }
    return reply.send(quote);
  } catch (error) {
    server.log.error(error, "Error fetching asset quote");
    captureException(error);
    return reply.code(500).send({ error: "Internal Server Error" });
  }
};
