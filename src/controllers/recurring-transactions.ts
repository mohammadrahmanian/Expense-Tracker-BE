import { RecurringTransaction } from "@prisma/client";
import { FastifyReply, FastifyRequest } from "fastify";
import {
  activateRecurringTransaction,
  createUserRecurringTransaction,
  deactivateRecurringTransaction,
  deleteUserRecurringTransaction,
  editUserRecurringTransaction,
  getUserRecurringTransactions,
} from "../services/recurring-transactions";
import { validateUserTransactionType } from "../services/transactions";
import { ValidationError } from "../utils/validation-error";
import { captureException } from "@sentry/node";

export const getRecurringTransactions = async (
  req: FastifyRequest,
  reply: FastifyReply,
) => {
  const { server, user } = req;

  try {
    const recurringTransactions = await getUserRecurringTransactions({
      userId: user.id,
      prisma: server.prisma,
    });
    return reply.send({ recurringTransactions });
  } catch (error) {
    server.log.error(error, "Error fetching recurring transactions");
    captureException(error);
    return reply.status(500).send({
      error: "Internal Server Error",
    });
  }
};

export const createRecurringTransaction = async (
  req: FastifyRequest<{ Body: RecurringTransaction }>,
  reply: FastifyReply,
) => {
  const { server, user } = req;

  const {
    title,
    amount,
    type,
    description,
    categoryId,
    recurrenceFrequency,
    startDate,
    endDate,
  } = req.body;
  const allowedFields = {
    title,
    amount,
    type,
    description,
    recurrenceFrequency,
    startDate,
    endDate,
  };

  try {
    // Ensure startDate is a Date object
    if (allowedFields.startDate && !(allowedFields.startDate instanceof Date)) {
      allowedFields.startDate = new Date(allowedFields.startDate);
    }

    if (allowedFields.endDate && !(allowedFields.endDate instanceof Date)) {
      allowedFields.endDate = new Date(allowedFields.endDate);
    }

    await validateUserTransactionType({
      transactionType: allowedFields.type,
      categoryId,
      userId: user.id,
      prisma: server.prisma,
    });

    const newRecurringTransaction = await createUserRecurringTransaction({
      recurringTransaction: allowedFields,
      categoryId,
      userId: user.id,
      prisma: server.prisma,
    });
    return reply.code(201).send(newRecurringTransaction);
  } catch (error) {
    server.log.error(error, "Error creating recurring transaction");

    if (error instanceof ValidationError) {
      return reply.status(400).send({
        error: "Bad Request",
        message: error.message,
        statusCode: 400,
      });
    }

    captureException(error);
    return reply.status(500).send({
      error: "Internal Server Error",
    });
  }
};

type RequestParams = {
  id: string;
};

export const deleteRecurringTransaction = async (
  req: FastifyRequest<{ Params: RequestParams }>,
  reply: FastifyReply,
) => {
  const { user, server } = req;
  const { id } = req.params;
  try {
    await deleteUserRecurringTransaction({
      id,
      userId: user.id,
      prisma: server.prisma,
    });

    return reply.code(204).send();
  } catch (error) {
    server.log.error(error, "Error deleting recurring transaction");
    captureException(error);
    return reply.status(500).send({
      error: "Internal Server Error",
    });
  }
};

export const editRecurringTransaction = async (
  req: FastifyRequest<{
    Body: Partial<RecurringTransaction>;
    Params: RequestParams;
  }>,
  reply: FastifyReply,
) => {
  const { user, server } = req;
  const { id } = req.params;
  const updates = req.body;
  if (!updates) {
    return reply.status(400).send({ error: "No updates provided" });
  }
  try {
    await editUserRecurringTransaction({
      id,
      userId: user.id,
      updates,
      prisma: server.prisma,
      log: server.log,
    });
    return reply.code(204).send();
  } catch (error) {
    server.log.error(error, "Error editing recurring transaction");
    captureException(error);
    return reply.status(500).send({
      error: "Internal Server Error",
    });
  }
};

export const toggleRecurringTransaction = async (
  req: FastifyRequest<{ Body: { active: boolean }; Params: RequestParams }>,
  reply: FastifyReply,
) => {
  const { user, server } = req;
  const { active } = req.body;
  const { id } = req.params;
  try {
    if (active) {
      await activateRecurringTransaction({
        id,
        userId: user.id,
        prisma: server.prisma,
      });
      return reply.code(204).send();
    }

    if (!active) {
      await deactivateRecurringTransaction({
        id,
        userId: user.id,
        prisma: server.prisma,
      });
      return reply.code(204).send();
    }
  } catch (error) {
    server.log.error(error, "Error toggling recurring transaction");
    captureException(error);
    return reply.status(500).send({
      error: "Internal Server Error",
    });
  }
};
