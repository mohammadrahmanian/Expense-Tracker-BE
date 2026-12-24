import FastifyAuth from "@fastify/auth";
import FastifyCookie from "@fastify/cookie";
import { captureException } from "@sentry/node";
import Fastify, { FastifyInstance } from "fastify";
import jwt from "jsonwebtoken";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { usersRoutes } from "../routes/users";
import { errorSchema } from "../schemas/error";
import { userSchema } from "../schemas/user";
import { verifyTokenPlugin } from "./auth";

vi.mock("@sentry/node", () => ({ captureException: vi.fn() }));

const SECRET = "test-secret";
const user = { id: "user-1", email: "jane@example.com", name: "Jane" };
const databaseError = new Error("connection to db.internal refused");

const createToken = (options: jwt.SignOptions = {}, secret = SECRET) =>
  jwt.sign({ userId: user.id }, secret, options);

describe("login check", () => {
  let app: FastifyInstance;
  const findUser = vi.fn();

  beforeEach(async () => {
    vi.stubEnv("JWT_SECRET", SECRET);
    vi.mocked(captureException).mockReset();
    findUser.mockReset().mockResolvedValue(user);
    app = Fastify();
    app.decorate("prisma", { user: { findUnique: findUser } } as never);
    app.register(FastifyCookie);
    app.register(FastifyAuth);
    app.register(verifyTokenPlugin);
    app.addSchema(userSchema);
    app.addSchema(errorSchema);
    app.register(usersRoutes);
    await app.ready();
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await app.close();
  });

  const getMe = (token?: string) =>
    app.inject({
      method: "GET",
      url: "/users/me",
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });

  test("should return the user when the token is valid", async () => {
    const response = await getMe(createToken());

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ user });
    expect(captureException).not.toHaveBeenCalled();
  });

  test.each([
    ["there is no token", undefined],
    ["the token is expired", createToken({ expiresIn: -1 })],
  ])("should return 401 without a report when %s", async (_, token) => {
    const response = await getMe(token);

    expect(response.statusCode).toBe(401);
    expect(captureException).not.toHaveBeenCalled();
  });

  test("should return 401 and report it when the signature is wrong", async () => {
    const response = await getMe(createToken({}, "other-secret"));

    expect(response.statusCode).toBe(401);
    expect(captureException).toHaveBeenCalledTimes(1);
    expect(captureException).toHaveBeenCalledWith(expect.any(Error), {
      level: "info",
    });
  });

  test("should return 401 and report it when the user does not exist", async () => {
    findUser.mockResolvedValue(null);

    const response = await getMe(createToken());

    expect(response.statusCode).toBe(401);
    expect(captureException).toHaveBeenCalledTimes(1);
    expect(captureException).toHaveBeenCalledWith(expect.any(Error), {
      level: "info",
    });
  });

  test("should return 500 and report it when the token check cannot read the database", async () => {
    findUser.mockRejectedValue(databaseError);

    const response = await getMe(createToken());

    expect(response.statusCode).toBe(500);
    expect(response.body).not.toContain("db.internal");
    expect(captureException).toHaveBeenCalledTimes(1);
  });

  test("should return 500 and report it when reading the profile fails", async () => {
    findUser.mockResolvedValueOnce(user).mockRejectedValueOnce(databaseError);

    const response = await getMe(createToken());

    expect(response.statusCode).toBe(500);
    expect(response.body).not.toContain("db.internal");
    expect(captureException).toHaveBeenCalledTimes(1);
  });

  test("should return 500 and report it when the JWT secret is missing", async () => {
    const token = createToken();
    vi.stubEnv("JWT_SECRET", "");

    const response = await getMe(token);

    expect(response.statusCode).toBe(500);
    expect(captureException).toHaveBeenCalledTimes(1);
    expect(captureException).toHaveBeenCalledWith(expect.any(Error), {
      level: "fatal",
    });
  });
});
