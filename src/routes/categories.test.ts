import FastifyAuth from "@fastify/auth";
import { Prisma } from "@prisma/client";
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
  const update = vi.fn();
  const $transaction = vi.fn();

  const duplicateNameError = new Prisma.PrismaClientKnownRequestError(
    "Unique constraint failed on the fields: (`name`,`userId`)",
    { code: "P2002", clientVersion: "6" },
  );

  beforeEach(async () => {
    vi.mocked(captureException).mockReset();
    create.mockReset();
    findUnique.mockReset();
    update.mockReset();
    $transaction.mockReset();
    app = Fastify();
    app.decorate("prisma", {
      category: { create, findUnique, update },
      $transaction,
    } as never);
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

  const put = (body: object) =>
    app.inject({ method: "PUT", url: "/categories/category-1", payload: body });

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

  test("should return 400 without a report when a new category has a duplicate name", async () => {
    create.mockRejectedValue(duplicateNameError);

    const response = await post({});

    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe("A category with this name already exists");
    expect(captureException).not.toHaveBeenCalled();
  });

  test("should return 400 without a report when an edit gives a duplicate name", async () => {
    update.mockRejectedValue(duplicateNameError);

    const response = await put({ name: "Food" });

    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe("A category with this name already exists");
    expect(captureException).not.toHaveBeenCalled();
  });

  test("should return 400 without a report when an edit with a parent gives a duplicate name", async () => {
    findUnique.mockImplementation(async ({ where }) => ({
      id: where.id,
      type: "EXPENSE",
      depth: 0,
      parentId: null,
      children: [],
    }));
    $transaction.mockRejectedValue(duplicateNameError);

    const response = await put({ name: "Food", parentId: "parent-1" });

    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe("A category with this name already exists");
    expect(captureException).not.toHaveBeenCalled();
  });

  test("should return 500 and report it when the database fails during an edit", async () => {
    update.mockRejectedValue(new Error("connection to db.internal refused"));

    const response = await put({ name: "Food" });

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

describe("category deletion", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    let categories = [
      { id: "food", userId: "jane", name: "Food", type: "EXPENSE" },
      { id: "john-food", userId: "john", name: "Food", type: "EXPENSE" },
    ];
    app = Fastify();
    app.decorate("prisma", {
      category: {
        findMany: async ({ where }) =>
          categories.filter((c) => c.userId === where.userId),
        delete: async ({ where }) => {
          const category = categories.find(
            (c) =>
              c.id === where.id && (!where.userId || c.userId === where.userId),
          );
          if (!category) throw new Error("Record not found");
          categories = categories.filter((c) => c !== category);
          return category;
        },
      },
    } as never);
    app.decorate("verifyToken", async (req) => {
      req.user = { id: String(req.headers["x-user"]) };
    });
    app.register(FastifyAuth);
    app.addSchema(categorySchema);
    app.addSchema(errorSchema);
    app.register(categoriesRoutes);
    await app.ready();
  });

  afterEach(() => app.close());

  const remove = (id: string) =>
    app.inject({
      method: "DELETE",
      url: `/categories/${id}`,
      headers: { "x-user": "jane" },
    });

  const getIds = async (user: string) => {
    const response = await app.inject({
      method: "GET",
      url: "/categories",
      headers: { "x-user": user },
    });
    return response.json().map(({ id }) => id);
  };

  test("should delete a category", async () => {
    const response = await remove("food");

    expect(response.statusCode).toBe(204);
    expect(await getIds("jane")).toEqual([]);
  });

  test("should not delete a category of a different user", async () => {
    await remove("john-food");

    expect(await getIds("john")).toEqual(["john-food"]);
  });
});
