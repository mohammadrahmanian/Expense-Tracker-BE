import FastifyAuth from "@fastify/auth";
import { captureException } from "@sentry/node";
import Fastify, { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { errorSchema } from "../schemas/error";
import { transactionSchema } from "../schemas/transaction";
import { transactionsRoutes } from "./transactions";

vi.mock("@sentry/node", () => ({ captureException: vi.fn() }));

const categories = [
  { id: "food", userId: "user-1", type: "EXPENSE" },
  { id: "salary", userId: "user-1", type: "INCOME" },
  { id: "other-user-food", userId: "user-2", type: "EXPENSE" },
];

const transactions = [
  { id: "tx-1", userId: "user-1", type: "EXPENSE", categoryId: "food" },
  { id: "tx-2", userId: "user-2", type: "EXPENSE", categoryId: "other-user-food" },
];

const body = {
  title: "Lunch",
  amount: 12.5,
  type: "EXPENSE",
  date: "2024-01-31T00:00:00.000Z",
  categoryId: "food",
};

describe("transactions", () => {
  let app: FastifyInstance;
  const findCategory = vi.fn();
  const create = vi.fn();
  const createRecurring = vi.fn();
  const update = vi.fn();
  const remove = vi.fn();

  beforeEach(async () => {
    vi.mocked(captureException).mockReset();
    findCategory.mockReset().mockImplementation(async ({ where }) =>
      categories.find((c) => c.id === where.id && c.userId === where.userId) ??
      null,
    );
    create.mockReset().mockImplementation(async ({ data }) => ({
      ...data,
      id: "new",
    }));
    createRecurring.mockReset();
    update.mockReset();
    remove.mockReset();

    const prisma = {
      category: { findFirst: findCategory },
      recurringTransaction: { create: createRecurring },
      transaction: {
        create,
        update,
        delete: remove,
        findUnique: async ({ where }) => {
          const found = transactions.find(
            (t) =>
              t.id === where.id && (!where.userId || t.userId === where.userId),
          );
          return found
            ? { ...found, category: { id: found.categoryId, type: found.type } }
            : null;
        },
      },
      $transaction: async (run) => run(prisma),
    };
    app = Fastify();
    app.decorate("prisma", prisma as never);
    app.decorate("verifyToken", async (req) => {
      req.user = { id: "user-1" };
    });
    app.register(FastifyAuth);
    app.addSchema(transactionSchema);
    app.addSchema(errorSchema);
    app.register(transactionsRoutes);
    await app.ready();
  });

  afterEach(() => app.close());

  const post = (changes: object) =>
    app.inject({
      method: "POST",
      url: "/transactions",
      payload: { ...body, ...changes },
    });

  const put = (id: string, changes: object) =>
    app.inject({ method: "PUT", url: `/transactions/${id}`, payload: changes });

  test("should create a transaction without a recurring transaction", async () => {
    const response = await post({});

    expect(response.statusCode).toBe(201);
    expect(create).toHaveBeenCalledOnce();
    expect(createRecurring).not.toHaveBeenCalled();
  });

  test("should also create a recurring transaction when it is recurring", async () => {
    const response = await post({
      isRecurring: true,
      recurrenceFrequency: "MONTHLY",
    });

    expect(response.statusCode).toBe(201);
    expect(create).toHaveBeenCalledOnce();
    expect(createRecurring.mock.calls[0][0].data).toMatchObject({
      title: "Lunch",
      recurrenceFrequency: "MONTHLY",
      startDate: body.date,
      endDate: null,
    });
  });

  test("should not create the transaction when the recurring transaction fails", async () => {
    createRecurring.mockRejectedValue(new Error("fail"));

    const response = await post({
      isRecurring: true,
      recurrenceFrequency: "MONTHLY",
    });

    expect(response.statusCode).toBe(500);
    expect(create).not.toHaveBeenCalled();
  });

  test.each([
    ["has a different type", "salary", "Transaction type must match category type (INCOME)"],
    ["belongs to a different user", "other-user-food", "Category with id other-user-food not found"],
  ])("should not create a transaction when the category %s", async (_, categoryId, message) => {
    const response = await post({ categoryId });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: "Bad Request", message });
    expect(create).not.toHaveBeenCalled();
    expect(captureException).not.toHaveBeenCalled();
  });

  test.each([
    ["create", () => post({})],
    ["edit", () => put("tx-1", { type: "EXPENSE" })],
  ])("should return 500 without details when the database fails on %s", async (_, send) => {
    findCategory.mockRejectedValue(new Error("connection to db.internal refused"));

    const response = await send();

    expect(response.statusCode).toBe(500);
    expect(response.body).not.toContain("db.internal");
    expect(captureException).toHaveBeenCalledOnce();
  });

  test("should edit only the given fields", async () => {
    const response = await put("tx-1", { title: "Dinner" });

    expect(response.statusCode).toBe(204);
    expect(update.mock.calls[0][0].data).toEqual({ title: "Dinner" });
  });

  test("should edit the type and the category together", async () => {
    const response = await put("tx-1", { type: "INCOME", categoryId: "salary" });

    expect(response.statusCode).toBe(204);
    expect(update.mock.calls[0][0].data).toEqual({
      type: "INCOME",
      category: { connect: { id: "salary" } },
    });
  });

  test.each([
    ["the new type does not match the current category", { type: "INCOME" }],
    ["the new category does not match the current type", { categoryId: "salary" }],
    ["the new category belongs to a different user", { categoryId: "other-user-food" }],
    ["the new category is empty", { categoryId: "" }],
  ])("should not edit a transaction when %s", async (_, changes) => {
    const response = await put("tx-1", changes);

    expect(response.statusCode).toBe(400);
    expect(response.json().message).toBe("Failed to edit transaction");
    expect(update).not.toHaveBeenCalled();
  });

  test.each([
    ["does not exist", "missing", 0],
    ["belongs to a different user", "tx-2", 1],
  ])("should return 404 when the transaction to edit %s", async (_, id, reports) => {
    const response = await put(id, { title: "Dinner" });

    expect(response.statusCode).toBe(404);
    expect(response.json().message).toBe(`Transaction with id ${id} not found`);
    expect(update).not.toHaveBeenCalled();
    expect(captureException).toHaveBeenCalledTimes(reports);
  });

  test("should return 404 for a transaction of a different user", async () => {
    const response = await app.inject({ method: "GET", url: "/transactions/tx-2" });

    expect(response.statusCode).toBe(404);
  });

  test("should delete only a transaction of the user", async () => {
    const response = await app.inject({
      method: "DELETE",
      url: "/transactions/tx-1",
    });

    expect(response.statusCode).toBe(204);
    expect(remove).toHaveBeenCalledWith({
      where: { id: "tx-1", userId: "user-1" },
    });
  });
});
