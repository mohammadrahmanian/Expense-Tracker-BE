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

describe("create recurring transaction", () => {
  let app: FastifyInstance;
  const create = vi.fn();
  const findFirst = vi.fn();

  beforeEach(async () => {
    vi.mocked(captureException).mockReset();
    create.mockReset();
    create.mockResolvedValue({ id: "recurring-1" });
    findFirst.mockReset();
    // Applies each filter of the query, as the database does
    findFirst.mockImplementation(async ({ where }) =>
      categories.find((category) =>
        Object.entries(where).every(([key, value]) => category[key] === value),
      ) ?? null,
    );
    app = Fastify();
    app.decorate("prisma", {
      category: { findFirst },
      recurringTransaction: { create },
    } as never);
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

  test("should return 201 when the category is valid", async () => {
    const response = await post({});

    expect(response.statusCode).toBe(201);
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        category: { connect: { id: "own-expense" } },
        user: { connect: { id: "user-1" } },
      }),
    });
  });

  test("should return 400 and save nothing when the category belongs to a different user", async () => {
    const response = await post({ categoryId: "other-expense" });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      error: "Bad Request",
      message: "Category with id other-expense not found",
      statusCode: 400,
    });
    expect(create).not.toHaveBeenCalled();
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
    expect(create).not.toHaveBeenCalled();
    expect(captureException).not.toHaveBeenCalled();
  });

  test("should return 500 and report it when the category check fails", async () => {
    findFirst.mockRejectedValue(new Error("connection to db.internal refused"));

    const response = await post({});

    expect(response.statusCode).toBe(500);
    expect(response.body).not.toContain("db.internal");
    expect(create).not.toHaveBeenCalled();
    expect(captureException).toHaveBeenCalled();
  });
});
