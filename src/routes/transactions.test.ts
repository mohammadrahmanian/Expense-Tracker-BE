import FastifyAuth from "@fastify/auth";
import { captureException } from "@sentry/node";
import Fastify, { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { errorSchema } from "../schemas/error";
import { recurringTransactionSchema } from "../schemas/recurring-transaction";
import { transactionSchema } from "../schemas/transaction";
import { recurringTransactionsRoutes } from "./recurring-transactions";
import { transactionsRoutes } from "./transactions";

vi.mock("@sentry/node", () => ({ captureException: vi.fn() }));

type Row = Record<string, unknown>;

const createTable = (initialRows: Row[] = []) => {
  let rows = initialRows;
  const find = ({ where }: { where: Row }) =>
    rows.find((row) => Object.keys(where).every((key) => row[key] === where[key]));
  const findRequired = (query: { where: Row }) => {
    const row = find(query);
    if (!row) throw new Error("Record not found");
    return row;
  };
  const toColumns = ({ category, user, ...columns }: Record<string, any>) => ({
    ...columns,
    ...(category ? { categoryId: category.connect.id } : {}),
    ...(user ? { userId: user.connect.id } : {}),
  });

  return {
    findUnique: async (query) => find(query) ?? null,
    findFirst: async (query) => find(query) ?? null,
    findMany: async ({ where }) => rows.filter((r) => r.userId === where.userId),
    count: async ({ where }) =>
      rows.filter((r) => r.userId === where.userId).length,
    create: async ({ data }) => {
      const row = { id: `new-${rows.length}`, ...toColumns(data) };
      rows = [...rows, row];
      return row;
    },
    update: async ({ where, data }) => {
      const row = findRequired({ where });
      const updated = { ...row, ...toColumns(data) };
      rows = rows.map((r) => (r === row ? updated : r));
      return updated;
    },
    delete: async ({ where }) => {
      const row = findRequired({ where });
      rows = rows.filter((r) => r !== row);
      return row;
    },
  };
};

const lunch = {
  title: "Lunch",
  amount: 12.5,
  type: "EXPENSE",
  date: "2024-01-31T00:00:00.000Z",
  description: "Pizza",
  categoryId: "food",
};

describe("transactions", () => {
  let app: FastifyInstance;
  let category: ReturnType<typeof createTable>;
  let recurringTransaction: ReturnType<typeof createTable>;
  let transaction: ReturnType<typeof createTable>;

  beforeEach(async () => {
    vi.mocked(captureException).mockReset();
    category = createTable([
      { id: "food", userId: "jane", type: "EXPENSE" },
      { id: "travel", userId: "jane", type: "EXPENSE" },
      { id: "salary", userId: "jane", type: "INCOME" },
      { id: "john-food", userId: "john", type: "EXPENSE" },
    ]);
    recurringTransaction = createTable();
    transaction = createTable([
      { id: "lunch", userId: "jane", ...lunch },
      { id: "john-lunch", userId: "john", ...lunch, categoryId: "john-food" },
    ]);
    const prisma = {
      category,
      recurringTransaction,
      transaction,
      $transaction: async (run) => {
        const undo: (() => Promise<Row>)[] = [];
        const withUndo = (table: ReturnType<typeof createTable>) => ({
          ...table,
          create: async (query) => {
            const row = await table.create(query);
            undo.push(() => table.delete({ where: { id: row.id } }));
            return row;
          },
        });
        try {
          return await run({
            category,
            recurringTransaction: withUndo(recurringTransaction),
            transaction: withUndo(transaction),
          });
        } catch (error) {
          await Promise.all(undo.map((undoCreate) => undoCreate()));
          throw error;
        }
      },
    };

    app = Fastify();
    app.decorate("prisma", prisma as never);
    app.decorate("verifyToken", async (req) => {
      req.user = { id: String(req.headers["x-user"] ?? "jane") };
    });
    app.register(FastifyAuth);
    app.addSchema(transactionSchema);
    app.addSchema(recurringTransactionSchema);
    app.addSchema(errorSchema);
    app.register(transactionsRoutes);
    app.register(recurringTransactionsRoutes);
    await app.ready();
  });

  afterEach(() => app.close());

  const get = (url: string, user = "jane") =>
    app.inject({ method: "GET", url, headers: { "x-user": user } });

  const post = (changes: object) =>
    app.inject({
      method: "POST",
      url: "/transactions",
      payload: { ...lunch, title: "Rent", ...changes },
    });

  const put = (id: string, changes: object) =>
    app.inject({ method: "PUT", url: `/transactions/${id}`, payload: changes });

  const getTitles = async () =>
    (await get("/transactions")).json().items.map(({ title }) => title);

  const getRecurring = async () =>
    (await get("/recurring-transactions")).json().recurringTransactions;

  test("should create a transaction that the user can get", async () => {
    const response = await post({});

    expect(response.statusCode).toBe(201);
    const created = await get(`/transactions/${response.json().id}`);
    expect(created.json()).toMatchObject({ ...lunch, title: "Rent" });
    expect(await getRecurring()).toEqual([]);
  });

  test("should also create a recurring transaction when it is recurring", async () => {
    const response = await post({
      isRecurring: true,
      recurrenceFrequency: "MONTHLY",
    });

    expect(response.statusCode).toBe(201);
    expect(await getTitles()).toEqual(["Lunch", "Rent"]);
    expect(await getRecurring()).toEqual([
      expect.objectContaining({
        title: "Rent",
        amount: 12.5,
        categoryId: "food",
        startDate: lunch.date,
        recurrenceFrequency: "MONTHLY",
        isActive: true,
      }),
    ]);
  });

  test.each([
    ["recurring transaction", () => recurringTransaction],
    ["transaction", () => transaction],
  ])("should save nothing when the %s fails", async (_, getTable) => {
    getTable().create = async () => {
      throw new Error("connection refused");
    };

    const response = await post({
      isRecurring: true,
      recurrenceFrequency: "MONTHLY",
    });

    expect(response.statusCode).toBe(500);
    expect(await getTitles()).toEqual(["Lunch"]);
    expect(await getRecurring()).toEqual([]);
  });

  test.each([
    ["has a different type", "salary", "Transaction type must match category type (INCOME)"],
    ["belongs to a different user", "john-food", "Category with id john-food not found"],
    ["does not exist", "missing", "Category with id missing not found"],
  ])("should not create a transaction when the category %s", async (_, categoryId, message) => {
    const response = await post({ categoryId });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: "Bad Request", message });
    expect(await getTitles()).toEqual(["Lunch"]);
    expect(captureException).not.toHaveBeenCalled();
  });

  test.each([
    ["create", () => post({})],
    ["edit", () => put("lunch", { type: "EXPENSE" })],
  ])("should hide and report a database error on %s", async (_, send) => {
    const databaseError = new Error("connection to db.internal refused");
    category.findFirst = category.findUnique = async () => {
      throw databaseError;
    };

    const response = await send();

    expect(response.statusCode).toBe(500);
    expect(response.body).not.toContain("db.internal");
    expect(captureException).toHaveBeenCalledWith(databaseError);
  });

  test.each([
    ["the title", { title: "Dinner" }],
    ["the category", { categoryId: "travel" }],
    ["the type and the category", { type: "INCOME", categoryId: "salary" }],
  ])("should edit only %s", async (_, changes) => {
    const response = await put("lunch", changes);

    expect(response.statusCode).toBe(204);
    expect((await get("/transactions/lunch")).json()).toEqual({
      id: "lunch",
      ...lunch,
      ...changes,
    });
  });

  test.each([
    ["the new type does not match the current category", { type: "INCOME" }],
    ["the new category does not match the current type", { categoryId: "salary" }],
    ["the new category belongs to a different user", { categoryId: "john-food" }],
    ["the new category is empty", { categoryId: "" }],
  ])("should not edit a transaction when %s", async (_, changes) => {
    const response = await put("lunch", { title: "Dinner", ...changes });

    expect(response.statusCode).toBe(400);
    expect(response.json().message).toBe("Failed to edit transaction");
    expect((await get("/transactions/lunch")).json()).toMatchObject(lunch);
  });

  test("should return 404 when the transaction to edit does not exist", async () => {
    const response = await put("missing", { title: "Dinner" });

    expect(response.statusCode).toBe(404);
  });

  test("should delete a transaction", async () => {
    const response = await app.inject({
      method: "DELETE",
      url: "/transactions/lunch",
    });

    expect(response.statusCode).toBe(204);
    expect((await get("/transactions/lunch")).statusCode).toBe(404);
  });

  test("should not let a user get, edit or delete a transaction of a different user", async () => {
    const url = "/transactions/john-lunch";

    expect((await get(url)).statusCode).toBe(404);
    expect((await put("john-lunch", { title: "Dinner" })).statusCode).toBe(404);
    await app.inject({ method: "DELETE", url });

    expect((await get(url, "john")).json()).toMatchObject({ title: "Lunch" });
  });

  test("should report an edit of a transaction of a different user", async () => {
    await put("john-lunch", { title: "Dinner" });

    expect(captureException).toHaveBeenCalled();
  });
});
