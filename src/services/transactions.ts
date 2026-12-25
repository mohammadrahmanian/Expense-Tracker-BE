import {
  Prisma,
  PrismaClient,
  RecurrenceFrequency,
  Transaction,
  Type,
} from "@prisma/client";
import { ValidationError } from "../utils/validation-error";
import { createUserRecurringTransaction } from "./recurring-transactions";

type TransactionInput = Omit<
  Transaction,
  "id" | "createdAt" | "updatedAt" | "userId" | "categoryId"
>;

type SortKey = keyof Pick<Transaction, "date" | "amount">;

export const getUserTransactions = async ({
  userId,
  prisma,
  limit,
  offset,
  sort,
  order,
  type,
  fromDate,
  toDate,
  categoryId,
  query,
}: {
  userId: string;
  prisma: PrismaClient;
  limit?: number;
  offset?: number;
  sort: SortKey;
  order?: "asc" | "desc";
  type?: Type;
  fromDate?: Date;
  toDate?: Date;
  categoryId?: string;
  query?: string;
}) => {
  try {
    return prisma.$transaction(async (tx) => {
      const whereClause: Prisma.TransactionWhereInput = {
        userId,
        ...(type ? { type } : {}),
        ...(fromDate || toDate
          ? {
              date: {
                ...(fromDate ? { gte: fromDate } : {}),
                ...(toDate ? { lte: toDate } : {}),
              },
            }
          : {}),
        ...(categoryId ? { categoryId } : {}),
        ...(query
          ? {
              OR: [
                { title: { contains: query, mode: "insensitive" } },
                { description: { contains: query, mode: "insensitive" } },
              ],
            }
          : {}),
      };

      const items = await tx.transaction.findMany({
        where: whereClause,
        take: limit,
        skip: offset,
        orderBy: sort
          ? {
              [sort]: order ?? "desc",
            }
          : {
              date: order ?? "desc",
            },
      });
      const total = await tx.transaction.count({
        where: whereClause,
      });

      return {
        items, // transactions in current page
        total, // total matching transactions across all pages
        count: items.length, // number of items in current page
      };
    });
  } catch (error) {
    throw new Error(`Failed to get user transactions: ${error.message}`, {
      cause: error,
    });
  }
};

export const createUserTransaction = async ({
  transaction,
  userId,
  categoryId,
  prisma,
}: {
  transaction: TransactionInput;
  userId: string;
  categoryId: string;
  prisma: PrismaClient | Prisma.TransactionClient;
}) => {
  try {
    const createdTransaction = await prisma.transaction.create({
      data: {
        ...transaction,
        category: {
          connect: { id: categoryId },
        },
        user: {
          connect: { id: userId },
        },
      },
    });

    return createdTransaction;
  } catch (error) {
    // Preserve known Prisma errors (e.g. P2002 unique-constraint) so callers
    // can detect them via instanceof/.code — wrapping in a plain Error here
    // would strip the type and break idempotency handling.
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      throw error;
    }
    throw new Error(`Failed to create transaction: ${error.message}`, {
      cause: error,
    });
  }
};

export const validateUserTransactionType = async ({
  transactionType,
  categoryId,
  userId,
  prisma,
}: {
  transactionType: Transaction["type"];
  categoryId: string;
  userId: string;
  prisma: PrismaClient;
}) => {
  const category = await prisma.category.findFirst({
    where: { id: categoryId, userId },
  });
  if (!category) {
    throw new ValidationError(`Category with id ${categoryId} not found`);
  }
  // Ensure the transaction type matches the category type
  if (transactionType && transactionType !== category.type) {
    throw new ValidationError(
      `Transaction type must match category type (${category.type})`
    );
  }
};

export const getUserTransaction = async ({
  id,
  userId,
  prisma,
}: {
  id: string;
  userId: string;
  prisma: PrismaClient;
}) => {
  return prisma.transaction.findUnique({ where: { id, userId } });
};

export const deleteUserTransaction = async ({
  id,
  userId,
  prisma,
}: {
  id: string;
  userId: string;
  prisma: PrismaClient;
}) => {
  await prisma.transaction.delete({ where: { id, userId } });
};

/**
 * Creates a transaction after a check of its category.
 * If isRecurring is true, it also creates the recurring transaction.
 * @throws A ValidationError if the category does not exist or has a different type
 */
export const validateAndCreateTransaction = async ({
  transaction,
  isRecurring,
  recurrenceFrequency,
  userId,
  categoryId,
  prisma,
}: {
  transaction: TransactionInput;
  isRecurring: boolean;
  recurrenceFrequency: RecurrenceFrequency;
  userId: string;
  categoryId: string;
  prisma: PrismaClient;
}) => {
  await validateUserTransactionType({
    transactionType: transaction.type,
    categoryId,
    userId,
    prisma,
  });

  if (!isRecurring) {
    return createUserTransaction({ transaction, userId, categoryId, prisma });
  }

  const { title, amount, type, description, date } = transaction;
  return prisma.$transaction(async (tx) => {
    await createUserRecurringTransaction({
      recurringTransaction: {
        title,
        amount,
        type,
        description,
        recurrenceFrequency,
        startDate: date || new Date(),
        endDate: null,
      },
      userId,
      categoryId,
      prisma: tx,
    });

    return createUserTransaction({
      transaction,
      userId,
      categoryId,
      prisma: tx,
    });
  });
};

/**
 * Edits a transaction that belongs to the user.
 * @returns "updated", or the reason why the user cannot edit the transaction
 * @throws A ValidationError if the category does not exist or has a different type
 */
export const editUserTransaction = async ({
  id,
  userId,
  categoryId,
  allowedFields,
  prisma,
}: {
  id: string;
  userId: string;
  categoryId?: string;
  allowedFields: Partial<TransactionInput>;
  prisma: PrismaClient;
}): Promise<"updated" | "not_found" | "not_owner"> => {
  const transaction = await prisma.transaction.findUnique({
    where: { id },
    select: { categoryId: true, type: true, userId: true },
  });

  if (!transaction) return "not_found";
  if (transaction.userId !== userId) return "not_owner";

  if (categoryId !== undefined || allowedFields.type) {
    await validateUserTransactionType({
      transactionType: allowedFields.type ?? transaction.type,
      categoryId: categoryId ?? transaction.categoryId,
      userId,
      prisma,
    });
  }

  await prisma.transaction.update({
    where: { id, userId },
    data: {
      ...(categoryId ? { category: { connect: { id: categoryId } } } : {}),
      ...allowedFields,
    },
  });

  return "updated";
};
