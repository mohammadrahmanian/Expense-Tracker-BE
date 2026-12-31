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

// Prisma starts a write only when the code waits for it or gives it to $transaction.
const createWrite = (run: () => unknown) => ({
  run,
  then: (onSuccess, onError) =>
    Promise.resolve().then(run).then(onSuccess, onError),
  catch: (onError) => Promise.resolve().then(run).catch(onError),
});

describe("category names", () => {
  let app: FastifyInstance;
  let category: Record<string, (query) => unknown>;

  beforeEach(async () => {
    vi.mocked(captureException).mockReset();
    const columns = { type: "EXPENSE", depth: 0, parentId: null };
    let rows = [
      { ...columns, id: "food", userId: "jane", name: "Food" },
      { ...columns, id: "dinner", userId: "jane", name: "Dinner" },
      { ...columns, id: "home", userId: "jane", name: "Home" },
      { ...columns, id: "pizza", userId: "jane", name: "Pizza", depth: 1, parentId: "dinner" },
      { ...columns, id: "john-travel", userId: "john", name: "Travel" },
    ];
    const find = ({ id, userId }: { id: string; userId?: string }) =>
      rows.find((row) => row.id === id && (!userId || row.userId === userId));
    const withChildren = (row: (typeof rows)[number]) => ({
      ...row,
      children: rows.filter((r) => r.parentId === row.id).map(withChildren),
    });
    const save = ({ user, parent, ...data }, current?: (typeof rows)[number]) => {
      const row = {
        ...columns,
        id: "new",
        ...current,
        ...data,
        ...(user ? { userId: user.connect.id } : {}),
        ...(parent ? { parentId: parent.connect.id } : {}),
      };
      const others = rows.filter((r) => r !== current);
      if (others.some((r) => r.name === row.name && r.userId === row.userId)) {
        throw new Prisma.PrismaClientKnownRequestError(
          "Unique constraint failed on the fields: (`name`,`userId`)",
          { code: "P2002", clientVersion: "6" },
        );
      }
      rows = [...others, row];
      return row;
    };
    category = {
      findMany: async ({ where }) =>
        rows.filter((row) => row.userId === where.userId),
      findUnique: async ({ where, include }) => {
        const row = find(where);
        if (!row) return null;
        return include?.children ? withChildren(row) : row;
      },
      create: ({ data }) => createWrite(() => save(data)),
      update: ({ where, data }) =>
        createWrite(() => {
          const row = find(where);
          if (!row) throw new Error("Record not found");
          return save(data, row);
        }),
    };

    app = Fastify();
    app.decorate("prisma", {
      category,
      // There is no "await" between the writes. Thus, a different write cannot
      // occur between them, and the undo applies only to these writes.
      $transaction: async (writes) => {
        const initialRows = rows;
        try {
          return writes.map((write) => write.run());
        } catch (error) {
          rows = initialRows;
          throw error;
        }
      },
    } as never);
    app.decorate("verifyToken", async (req) => {
      req.user = { id: String(req.headers["x-user"] ?? "jane") };
    });
    app.register(FastifyAuth);
    app.addSchema(categorySchema);
    app.addSchema(errorSchema);
    app.register(categoriesRoutes);
    await app.ready();
  });

  afterEach(() => app.close());

  const post = (payload: object) =>
    app.inject({ method: "POST", url: "/categories", payload });

  const editDinner = (payload: object) =>
    app.inject({ method: "PUT", url: "/categories/dinner", payload });

  const getCategories = async (user = "jane") =>
    (
      await app.inject({
        method: "GET",
        url: "/categories",
        headers: { "x-user": user },
      })
    )
      .json()
      .map(({ name, parentId }) => ({ name, parentId }));

  const initialCategories = [
    { name: "Food", parentId: null },
    { name: "Dinner", parentId: null },
    { name: "Home", parentId: null },
    { name: "Pizza", parentId: "dinner" },
  ];

  test.each([
    ["is created", () => post({ name: "Food", type: "EXPENSE" })],
    ["gets a new name", () => editDinner({ name: "Food" })],
    [
      "gets a new name and parent",
      () => editDinner({ name: "Food", parentId: "home" }),
    ],
  ])(
    "should return 400 and save nothing when a category %s and the name exists",
    async (_, send) => {
      const response = await send();

      expect(response.statusCode).toBe(400);
      expect(response.json().error).toBe(
        "A category with this name already exists",
      );
      expect(captureException).not.toHaveBeenCalled();
      expect(await getCategories()).toEqual(initialCategories);
    },
  );

  test("should save the new name and parent when the name does not exist", async () => {
    const response = await editDinner({ name: "Supper", parentId: "home" });

    expect(response.statusCode).toBe(200);
    expect(await getCategories()).toContainEqual({
      name: "Supper",
      parentId: "home",
    });
  });

  test("should save the other changes when an edit keeps the name", async () => {
    const response = await editDinner({ name: "Dinner", parentId: "home" });

    expect(response.statusCode).toBe(200);
    expect(await getCategories()).toContainEqual({
      name: "Dinner",
      parentId: "home",
    });
  });

  test("should permit a name that only a different user has", async () => {
    const response = await post({ name: "Travel", type: "EXPENSE" });

    expect(response.statusCode).toBe(201);
    const travel = { name: "Travel", parentId: null };
    expect(await getCategories()).toContainEqual(travel);
    expect(await getCategories("john")).toEqual([travel]);
  });

  test("should save nothing when a child category cannot move with its parent", async () => {
    const { update } = category;
    category.update = (query) =>
      query.where.id === "pizza"
        ? createWrite(() => {
            throw new Error("connection refused");
          })
        : update(query);

    const response = await editDinner({ name: "Supper", parentId: "home" });

    expect(response.statusCode).toBe(500);
    expect(await getCategories()).toEqual(initialCategories);
  });

  test("should return 500 and report it when the database fails during an edit", async () => {
    category.update = async () => {
      throw new Error("connection to db.internal refused");
    };

    const response = await editDinner({ name: "Supper" });

    expect(response.statusCode).toBe(500);
    expect(response.body).not.toContain("db.internal");
    expect(captureException).toHaveBeenCalled();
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
