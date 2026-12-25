import FastifyAuth from "@fastify/auth";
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
  const findMany = vi.fn();

  beforeEach(async () => {
    findMany.mockReset().mockResolvedValue([]);
    app = Fastify();
    app.decorate("prisma", { transaction: { findMany } } as never);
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
    const response = await getReports("2024-02-29", "2024-02-29");

    expect(response.statusCode).toBe(200);
    expect(findMany.mock.calls[0][0].where).toEqual({
      userId: "user-1",
      date: {
        gte: new Date("2024-02-29T00:00:00.000Z"),
        lte: new Date("2024-02-29T23:59:59.999Z"),
      },
    });
  });

  test("should return 400 when the start is after the end", async () => {
    const response = await getReports("2024-03-01", "2024-02-29");

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      error: "startDate cannot be after endDate",
    });
    expect(findMany).not.toHaveBeenCalled();
  });
});
