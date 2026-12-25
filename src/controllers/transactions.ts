import { RecurrenceFrequency, Transaction, Type } from "@prisma/client";

import { FastifyReply, FastifyRequest, RouteHandlerMethod } from "fastify";

import { captureException } from "@sentry/node";
import { importCsvRecords } from "../services/data-exchange";
import {
  deleteUserTransaction,
  editUserTransaction,
  getUserTransaction,
  getUserTransactions,
  validateAndCreateTransaction,
} from "../services/transactions";
import { ValidationError } from "../utils/validation-error";

type RequestParams = {
  id: string;
};

export const getTransactions: RouteHandlerMethod = async (
  req: FastifyRequest<{
    Querystring: {
      limit?: number;
      offset?: number;
      sort?: string;
      order?: "asc" | "desc";
      type?: Type;
      fromDate?: string;
      toDate?: string;
      categoryId?: string;
      query?: string;
    };
  }>,
  reply: FastifyReply,
) => {
  const { user, server } = req;
  const {
    limit = 50,
    offset = 0,
    sort = "date",
    order = "desc",
    type,
    categoryId,
    fromDate,
    toDate,
    query,
  } = req.query;

  const allowedSorts = new Set(["date", "amount"]);
  const normalizedSort = allowedSorts.has(sort ?? "") ? sort! : "date";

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
    const transactions = await getUserTransactions({
      userId: user.id,
      prisma: server.prisma,
      limit: Number(limit),
      offset: Number(offset),
      sort: normalizedSort as "date" | "amount",
      order,
      type,
      fromDate: parsedFromDate,
      toDate: parsedToDate,
      categoryId,
      query,
    });
    return reply.send(transactions);
  } catch (error) {
    server.log.error(error, "Error fetching transactions");
    captureException(error);
    return reply.code(500).send({
      error: "Internal Server Error",
    });
  }
};

export const getTransaction: RouteHandlerMethod = async (
  req: FastifyRequest<{ Params: RequestParams }>,
  reply: FastifyReply,
) => {
  const { id } = req.params;
  const { user, server } = req;
  try {
    const transaction = await getUserTransaction({
      id,
      userId: user.id,
      prisma: server.prisma,
    });
    if (!transaction) {
      return reply.code(404).send({
        error: "Not Found",
        message: `Transaction with id ${id} not found`,
        statusCode: 404,
      });
    }
    return reply.send(transaction);
  } catch (error) {
    server.log.error(error, "Error fetching transaction");
    captureException(error);
    return reply.code(500).send({
      error: "Internal Server Error",
    });
  }
};

export const createTransaction = async (
  req: FastifyRequest<{
    Body: Transaction & {
      isRecurring: boolean;
      recurrenceFrequency: RecurrenceFrequency;
    };
  }>,
  reply: FastifyReply,
) => {
  const {
    user,
    server: { prisma, log },
  } = req;

  // Extract only the allowed fields from the request body
  const {
    title,
    amount,
    type,
    description,
    categoryId,
    isRecurring,
    recurrenceFrequency,
    date,
  } = req.body;
  const allowedFields = {
    title,
    amount,
    type,
    description,
    date,
    idempotencyKey: null,
  };

  try {
    const transaction = await validateAndCreateTransaction({
      transaction: allowedFields,
      isRecurring,
      recurrenceFrequency,
      userId: user.id,
      categoryId,
      prisma,
    });

    return reply.code(201).send(transaction);
  } catch (error) {
    log.error(error, "Error creating transaction");
    if (error instanceof ValidationError) {
      return reply.code(400).send({
        error: "Bad Request",
        message: error.message,
      });
    }
    captureException(error);
    return reply.code(500).send({
      error: "Internal Server Error",
    });
  }
};

export const deleteTransaction = async (
  req: FastifyRequest<{ Params: RequestParams }>,
  reply: FastifyReply,
) => {
  const { id } = req.params;
  const { user, server } = req;
  try {
    await deleteUserTransaction({
      id,
      userId: user.id,
      prisma: server.prisma,
    });

    return reply.code(204).send();
  } catch (error) {
    server.log.error(error, "Error deleting transaction");
    captureException(error);
    return reply.code(500).send({
      error: "Internal Server Error",
    });
  }
};

// Edit Transaction doesn't allow recurrence change because of performance issue it can cause
export const editTransaction = async (
  req: FastifyRequest<{ Params: RequestParams; Body: Partial<Transaction> }>,
  reply: FastifyReply,
) => {
  const { id } = req.params;
  const {
    user,
    server: { prisma, log },
  } = req;

  const { title, amount, type, description, categoryId, date } = req.body;
  // Create allowedFields object with only scalar fields (excluding categoryId and undefined values)
  const allowedFields = Object.fromEntries(
    Object.entries({
      title,
      amount,
      type,
      description,
      date,
    }).filter(([, value]) => value !== undefined),
  );

  try {
    const result = await editUserTransaction({
      id,
      userId: user.id,
      categoryId,
      allowedFields,
      prisma,
    });

    if (result === "not_found") {
      log.error(`Transaction with id ${id} not found`);
    }

    if (result === "not_owner") {
      log.error(`User ${user.id} is not authorized to edit transaction ${id}`);
      captureException(new Error("Unauthorized transaction edit attempt"), {
        tags: { endpoint: "editTransaction" },
        extra: { transactionId: id },
      });
    }

    // Also return 404 to a user who is not the owner, to avoid exposing the existence of the transaction
    if (result !== "updated") {
      return reply.code(404).send({
        error: "Not Found",
        message: `Transaction with id ${id} not found`,
      });
    }

    return reply.code(204).send();
  } catch (error) {
    log.error(error, "Error editing transaction");
    if (error instanceof ValidationError) {
      return reply.code(400).send({
        error: "Bad Request",
        message: "Failed to edit transaction",
      });
    }
    captureException(error);
    return reply.code(500).send({
      error: "Internal Server Error",
    });
  }
};

export const importTransactionFile = async (
  request: FastifyRequest,
  reply: FastifyReply,
) => {
  const { server, user } = request;

  const data = await request.file();

  if (!data) {
    return reply.code(400).send({
      error: "Bad Request",
      message: "No file uploaded",
    });
  }

  if (data.mimetype !== "text/csv") {
    return reply.code(400).send({
      error: "Bad Request",
      message: "Invalid file type. Only CSV files are allowed.",
    });
  }

  try {
    const { successfulRecords, failedRecords } = await importCsvRecords({
      data,
      userId: user.id,
      prisma: server.prisma,
      log: server.log,
    });

    return reply.send({
      message: "File processed successfully",
      successfulRecords,
      failedRecords,
    });
  } catch (error) {
    server.log.error(error, "Error importing transactions");
    captureException(error);
    return reply.code(500).send({
      error: "Internal Server Error",
    });
  }
};
