import { AssetClass, InvestmentSide } from "@prisma/client";
import { captureException } from "@sentry/node";
import { FastifyReply, FastifyRequest } from "fastify";

import {
  CreateInvestmentInput,
  EditInvestmentInput,
  createUserInvestment,
  deleteUserInvestment,
  editUserInvestment,
  getUserInvestment,
  getUserInvestments,
  isInvestmentValidationError,
} from "../services/investments";

type RequestParams = { id: string };

export const getInvestments = async (
  req: FastifyRequest<{
    Querystring: {
      limit?: number;
      offset?: number;
      assetId?: string;
      assetClass?: AssetClass;
      side?: InvestmentSide;
      fromDate?: string;
      toDate?: string;
    };
  }>,
  reply: FastifyReply,
) => {
  const { user, server } = req;
  const {
    limit = 50,
    offset = 0,
    assetId,
    assetClass,
    side,
    fromDate,
    toDate,
  } = req.query;

  const parsedFromDate = fromDate ? new Date(fromDate) : undefined;
  const parsedToDate = toDate ? new Date(toDate) : undefined;
  if (parsedFromDate && isNaN(parsedFromDate.getTime())) {
    return reply
      .code(400)
      .send({ error: "Bad Request", message: "Invalid fromDate format" });
  }
  if (parsedToDate && isNaN(parsedToDate.getTime())) {
    return reply
      .code(400)
      .send({ error: "Bad Request", message: "Invalid toDate format" });
  }

  try {
    const result = await getUserInvestments({
      prisma: server.prisma,
      userId: user.id,
      limit: Number(limit),
      offset: Number(offset),
      assetId,
      assetClass,
      side,
      fromDate: parsedFromDate,
      toDate: parsedToDate,
    });
    return reply.send(result);
  } catch (error) {
    server.log.error("Error fetching investments:", error);
    captureException(error);
    return reply.code(500).send({ error: "Internal Server Error" });
  }
};

export const getInvestment = async (
  req: FastifyRequest<{ Params: RequestParams }>,
  reply: FastifyReply,
) => {
  const { id } = req.params;
  const { user, server } = req;
  try {
    const investment = await getUserInvestment({
      prisma: server.prisma,
      userId: user.id,
      id,
    });
    if (!investment) {
      return reply.code(404).send({
        error: "Not Found",
        message: `Investment with id ${id} not found`,
        statusCode: 404,
      });
    }
    return reply.send(investment);
  } catch (error) {
    server.log.error("Error fetching investment:", error);
    captureException(error);
    return reply.code(500).send({ error: "Internal Server Error" });
  }
};

export const createInvestment = async (
  req: FastifyRequest<{
    Body: Omit<CreateInvestmentInput, "date"> & { date: string };
  }>,
  reply: FastifyReply,
) => {
  const { user, server } = req;
  const {
    assetId,
    side,
    date,
    quantity,
    fees,
    notes,
    unitPriceEur,
    unitPriceUsd,
    unitPriceNative,
    nativeCurrency,
    fxRateToEur,
  } = req.body;

  const parsedDate = new Date(date);
  if (isNaN(parsedDate.getTime())) {
    return reply
      .code(400)
      .send({ error: "Bad Request", message: "Invalid date format" });
  }

  try {
    const investment = await createUserInvestment({
      prisma: server.prisma,
      userId: user.id,
      input: {
        assetId,
        side,
        date: parsedDate,
        quantity,
        fees,
        notes,
        unitPriceEur,
        unitPriceUsd,
        unitPriceNative,
        nativeCurrency,
        fxRateToEur,
      },
    });
    return reply.code(201).send(investment);
  } catch (error) {
    if (isInvestmentValidationError(error)) {
      captureException(error, { level: "info" });
      return reply
        .code(400)
        .send({ error: "Bad Request", message: error.message });
    }
    server.log.error("Error creating investment:", error);
    captureException(error);
    return reply.code(500).send({ error: "Internal Server Error" });
  }
};

export const editInvestment = async (
  req: FastifyRequest<{
    Params: RequestParams;
    Body: Omit<EditInvestmentInput, "date"> & { date?: string };
  }>,
  reply: FastifyReply,
) => {
  const { id } = req.params;
  const { user, server } = req;
  const { date, ...rest } = req.body;

  let parsedDate: Date | undefined;
  if (date !== undefined) {
    parsedDate = new Date(date);
    if (isNaN(parsedDate.getTime())) {
      return reply
        .code(400)
        .send({ error: "Bad Request", message: "Invalid date format" });
    }
  }

  try {
    const updated = await editUserInvestment({
      prisma: server.prisma,
      userId: user.id,
      id,
      updates: { ...rest, date: parsedDate },
    });
    if (!updated) {
      return reply.code(404).send({
        error: "Not Found",
        message: `Investment with id ${id} not found`,
        statusCode: 404,
      });
    }
    return reply.send(updated);
  } catch (error) {
    if (isInvestmentValidationError(error)) {
      captureException(error, { level: "info" });
      return reply
        .code(400)
        .send({ error: "Bad Request", message: error.message });
    }
    server.log.error("Error editing investment:", error);
    captureException(error);
    return reply.code(500).send({ error: "Internal Server Error" });
  }
};

export const deleteInvestment = async (
  req: FastifyRequest<{ Params: RequestParams }>,
  reply: FastifyReply,
) => {
  const { id } = req.params;
  const { user, server } = req;
  try {
    const result = await deleteUserInvestment({
      prisma: server.prisma,
      userId: user.id,
      id,
    });
    if (result === "not_found") {
      return reply.code(404).send({
        error: "Not Found",
        message: `Investment with id ${id} not found`,
        statusCode: 404,
      });
    }
    if (result === "would_break_holdings") {
      return reply.code(400).send({
        error: "Bad Request",
        message:
          "Deleting this trade would make the quantity held negative at some point",
      });
    }
    return reply.code(204).send();
  } catch (error) {
    server.log.error("Error deleting investment:", error);
    captureException(error);
    return reply.code(500).send({ error: "Internal Server Error" });
  }
};
