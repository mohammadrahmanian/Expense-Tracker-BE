import FastifyAuth from "@fastify/auth";
import FastifyCookie from "@fastify/cookie";
import { User } from "@prisma/client";
import Fastify, { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { errorSchema } from "../schemas/error";
import { userSchema } from "../schemas/user";
import { usersRoutes } from "./users";

vi.mock("../services/categories", () => ({ createDefaultCategories: vi.fn() }));

const credentials = { email: "jane@example.com", password: "test-password" };

describe("user name", () => {
  let app: FastifyInstance;
  let users: User[];

  beforeEach(async () => {
    vi.stubEnv("JWT_SECRET", "test-secret");
    users = [];
    app = Fastify();
    app.decorate("prisma", {
      user: {
        findUnique: async ({ where }) =>
          users.find((u) => u.id === where.id || u.email === where.email) ??
          null,
        create: async ({ data }) => {
          const user = { id: `user-${users.length + 1}`, ...data };
          users.push(user);
          return user;
        },
      },
    } as never);
    app.decorate("verifyToken", async (req) => {
      req.user = { id: "user-1" };
    });
    app.register(FastifyCookie);
    app.register(FastifyAuth);
    app.addSchema(userSchema);
    app.addSchema(errorSchema);
    app.register(usersRoutes);
    await app.ready();
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await app.close();
  });

  const register = (body: object) =>
    app.inject({ method: "POST", url: "/users/register", payload: body });

  test("should save the name and return it from register, login and me", async () => {
    const registered = await register({ ...credentials, name: "  Jane Doe " });
    const loggedIn = await app.inject({
      method: "POST",
      url: "/users/login",
      payload: credentials,
    });
    const me = await app.inject({ method: "GET", url: "/users/me" });

    const user = { id: "user-1", email: credentials.email, name: "Jane Doe" };
    expect(registered.statusCode).toBe(201);
    expect(registered.json()).toEqual({ user });
    expect(loggedIn.json()).toEqual({ user });
    expect(me.json()).toEqual({ user });
  });

  test.each([
    ["is missing", {}],
    ["is blank", { name: "   " }],
  ])("should register without a name when it %s", async (_, body) => {
    const response = await register({ ...credentials, ...body });

    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({
      user: { id: "user-1", email: credentials.email },
    });
    expect(users[0].name).toBeNull();
  });

  test("should reject a name longer than 100 characters", async () => {
    const response = await register({ ...credentials, name: "a".repeat(101) });

    expect(response.statusCode).toBe(400);
    expect(users).toHaveLength(0);
  });
});
