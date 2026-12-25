import FastifyAuth from "@fastify/auth";
import { Prisma } from "@prisma/client";
import Fastify, { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { errorSchema } from "../schemas/error";
import { dashboardRoutes } from "./dashboard";

vi.mock("@sentry/node", () => ({ captureException: vi.fn() }));

describe("dashboard errors", () => {
  let app: FastifyInstance;
  let logs: string;

  beforeEach(async () => {
    logs = "";
    const fail = async () => {
      throw new Error("connection refused");
    };
    app = Fastify({
      logger: { stream: { write: (line: string) => void (logs += line) } },
    });
    app.decorate("prisma", {
      $transaction: fail,
      transaction: { findMany: fail, aggregate: fail, groupBy: fail },
      category: { findMany: fail },
    } as never);
    app.decorate("verifyToken", async (req) => {
      req.user = { id: "user-1" };
    });
    app.register(FastifyAuth);
    app.addSchema(errorSchema);
    app.register(dashboardRoutes);
    await app.ready();
  });

  afterEach(() => app.close());

  test("should write the cause of a failed request to the log", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/dashboard/stats",
    });

    expect(response.statusCode).toBe(500);
    expect(response.body).not.toContain("connection refused");
    expect(logs).toContain("Error fetching dashboard stats");
    expect(logs).toContain("connection refused");
  });
});

describe("dashboard report dates", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    const expenses = [
      { date: "2024-02-28T23:59:59.999Z", amount: 1 },
      { date: "2024-02-29T00:00:00.000Z", amount: 10 },
      { date: "2024-02-29T23:59:59.999Z", amount: 100 },
      { date: "2024-03-01T00:00:00.000Z", amount: 1000 },
    ].map(({ date, amount }) => ({
      date: new Date(date),
      amount: new Prisma.Decimal(amount),
      type: "EXPENSE",
      categoryId: "food",
      category: { name: "Food", color: null },
    }));
    app = Fastify();
    app.decorate("prisma", {
      transaction: {
        findMany: async ({ where: { date } }) =>
          expenses.filter((e) => e.date >= date.gte && e.date <= date.lte),
      },
    } as never);
    app.decorate("verifyToken", async (req) => {
      req.user = { id: "user-1" };
    });
    app.register(FastifyAuth);
    app.addSchema(errorSchema);
    app.register(dashboardRoutes);
    await app.ready();
  });

  afterEach(() => app.close());

  const getReports = (startDate: string, endDate: string) =>
    app.inject({
      method: "GET",
      url: "/dashboard/reports",
      query: { startDate, endDate },
    });

  test("should include the full start day and the full end day", async () => {
    const oneDay = await getReports("2024-02-29", "2024-02-29");
    const twoDays = await getReports("2024-02-28", "2024-02-29");

    expect(oneDay.json().summary.totalExpenses).toBe(110);
    expect(twoDays.json().summary.totalExpenses).toBe(111);
  });

  test("should return 400 when the start is after the end", async () => {
    const response = await getReports("2024-03-01", "2024-02-29");

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      error: "startDate cannot be after endDate",
    });
  });
});
