import { FastifyInstance } from "fastify";
import {
  createUser,
  getUser,
  loginUser,
  logoutUser,
} from "../controllers/users";

const createUserOpts = {
  schema: {
    response: {
      201: {
        properties: {
          user: { $ref: "userSchema#" },
        },
      },
      400: { $ref: "errorSchema#" },
      500: { $ref: "errorSchema#" },
    },
    body: {
      type: "object",
      required: ["password", "email"],

      properties: {
        password: { $ref: "userSchema#/properties/password" },
        email: { $ref: "userSchema#/properties/email" },
        name: { $ref: "userSchema#/properties/name" },
      },
    },
  },
  handler: createUser,
};

const loginUserOpts = {
  schema: {
    body: {
      type: "object",
      properties: {
        email: { $ref: "userSchema#/properties/email" },
        password: { $ref: "userSchema#/properties/password" },
      },
    },
    response: {
      200: {
        type: "object",
        properties: {
          user: { $ref: "userSchema#" },
        },
      },
      401: { $ref: "errorSchema#" },
      500: { $ref: "errorSchema#" },
    },
  },
  handler: loginUser,
};

const logoutUserOpts = {
  schema: {
    response: {
      200: {
        type: "object",
        properties: {
          message: { type: "string" },
        },
      },
    },
  },
  handler: logoutUser,
};

const getUserOpts = {
  schema: {
    response: {
      200: {
        type: "object",
        properties: {
          user: { $ref: "userSchema#" },
        },
      },
      404: { $ref: "errorSchema#" },
      500: { $ref: "errorSchema#" },
    },
  },
  handler: getUser,
};

export const usersRoutes = (fastify: FastifyInstance, options, done) => {
  fastify.post("/users/register", createUserOpts);

  fastify.post("/users/login", loginUserOpts);

  fastify.post("/users/logout", {
    ...logoutUserOpts,
    preHandler: fastify.auth([fastify.verifyToken]),
  });

  fastify.get("/users/me", {
    ...getUserOpts,
    preHandler: fastify.auth([fastify.verifyToken]),
  });

  done();
};
