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
