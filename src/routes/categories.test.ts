import FastifyAuth from "@fastify/auth";
import { captureException } from "@sentry/node";
import Fastify, { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { categorySchema } from "../schemas/category";
import { errorSchema } from "../schemas/error";
import { categoriesRoutes } from "./categories";

vi.mock("@sentry/node", () => ({ captureException: vi.fn() }));

describe("category errors", () => {
  let app: FastifyInstance;
  const create = vi.fn();
  const findUnique = vi.fn();

  beforeEach(async () => {
    vi.mocked(captureException).mockReset();
    create.mockReset();
    findUnique.mockReset();
    app = Fastify();
    app.decorate("prisma", { category: { create, findUnique } } as never);
    app.decorate("verifyToken", async (req) => {
      req.user = { id: "user-1" };
    });
    app.register(FastifyAuth);
    app.addSchema(categorySchema);
    app.addSchema(errorSchema);
    app.register(categoriesRoutes);
    await app.ready();
  });

  afterEach(() => app.close());

  const post = (body: object) =>
    app.inject({
      method: "POST",
      url: "/categories",
      payload: { name: "Food", type: "EXPENSE", ...body },
    });

  test("should return 400 without a report when the color is not valid", async () => {
    const response = await post({ color: "red" });

    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe("color must be a valid hex color string");
    expect(captureException).not.toHaveBeenCalled();
  });

  test("should return 500 and report it when the database fails", async () => {
    create.mockRejectedValue(new Error("connection to db.internal refused"));

    const response = await post({});

    expect(response.statusCode).toBe(500);
    expect(response.body).not.toContain("db.internal");
    expect(captureException).toHaveBeenCalled();
  });

  test("should report the original error when a service adds its own message", async () => {
    const databaseError = new Error("connection refused");
    findUnique.mockRejectedValue(databaseError);

    await app.inject({ method: "GET", url: "/categories/category-1" });

    expect(captureException).toHaveBeenLastCalledWith(
      expect.objectContaining({ cause: databaseError }),
    );
  });
});
