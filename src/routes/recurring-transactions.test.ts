import FastifyAuth from "@fastify/auth";
import { captureException } from "@sentry/node";
import Fastify, { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { errorSchema } from "../schemas/error";
import { recurringTransactionSchema } from "../schemas/recurring-transaction";
import { recurringTransactionsRoutes } from "./recurring-transactions";

vi.mock("@sentry/node", () => ({ captureException: vi.fn() }));

const categories = [
  { id: "own-expense", userId: "user-1", type: "EXPENSE" },
  { id: "own-income", userId: "user-1", type: "INCOME" },
  { id: "other-expense", userId: "user-2", type: "EXPENSE" },
];

// Keeps the records in memory, so that the tests do not depend on the queries
const createDatabase = () => {
  const saved = [];
  const matches = (where: object) => (record: object) =>
    Object.entries(where).every(([key, value]) => record[key] === value);
  const findCategory = async ({ where }) =>
    categories.find(matches(where)) ?? null;

  return {
    category: { findFirst: findCategory, findUnique: findCategory },
    recurringTransaction: {
      create: async ({ data: { user, category, ...fields } }) => {
        const record = {
          id: `recurring-${saved.length + 1}`,
          ...fields,
          // Prisma accepts a relation as "connect" or as an id
          userId: user?.connect.id ?? fields.userId,
          categoryId: category?.connect.id ?? fields.categoryId,
        };
        saved.push(record);
        return record;
      },
      findMany: async ({ where }) => saved.filter(matches(where)),
    },
  };
};

describe("create recurring transaction", () => {
  let app: FastifyInstance;
  let database: ReturnType<typeof createDatabase>;

  beforeEach(async () => {
    vi.mocked(captureException).mockReset();
    database = createDatabase();
    app = Fastify();
    app.decorate("prisma", database as never);
    app.decorate("verifyToken", async (req) => {
      req.user = { id: "user-1" };
    });
    app.register(FastifyAuth);
    app.addSchema(recurringTransactionSchema);
    app.addSchema(errorSchema);
    app.register(recurringTransactionsRoutes);
    await app.ready();
  });

  afterEach(() => app.close());

  const post = (body: object) =>
    app.inject({
      method: "POST",
      url: "/recurring-transactions",
      payload: {
        title: "Rent",
        amount: 500,
        type: "EXPENSE",
        categoryId: "own-expense",
        recurrenceFrequency: "MONTHLY",
        startDate: "2026-01-31T00:00:00.000Z",
        ...body,
      },
    });

  const getSaved = async () => {
    const response = await app.inject({
      method: "GET",
      url: "/recurring-transactions",
    });
    expect(response.statusCode).toBe(200);
    return response.json().recurringTransactions;
  };

  test("should save the recurring transaction when the category is valid", async () => {
    const response = await post({});

    expect(response.statusCode).toBe(201);
    expect(await getSaved()).toEqual([
      expect.objectContaining({
        title: "Rent",
        amount: 500,
        type: "EXPENSE",
        categoryId: "own-expense",
      }),
    ]);
  });

  test("should return 400 and save nothing when the category belongs to a different user", async () => {
    const response = await post({ categoryId: "other-expense" });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      error: "Bad Request",
      message: "Category with id other-expense not found",
      statusCode: 400,
    });
    expect(await getSaved()).toEqual([]);
    expect(captureException).not.toHaveBeenCalled();
  });

  test("should return 400 and save nothing when the category has a different type", async () => {
    const response = await post({ categoryId: "own-income" });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      error: "Bad Request",
      message: "Transaction type must match category type (INCOME)",
      statusCode: 400,
    });
    expect(await getSaved()).toEqual([]);
    expect(captureException).not.toHaveBeenCalled();
  });

  test("should return 500, save nothing and report it when the database fails", async () => {
    const fail = async () => {
      throw new Error("connection to db.internal refused");
    };
    database.category.findFirst = fail;
    database.category.findUnique = fail;

    const response = await post({});

    expect(response.statusCode).toBe(500);
    expect(response.body).not.toContain("db.internal");
    expect(await getSaved()).toEqual([]);
    expect(captureException).toHaveBeenCalled();
  });
});
