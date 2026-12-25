import { User } from "@prisma/client";
import { captureException } from "@sentry/node";
import { FastifyPluginAsync, FastifyRequest } from "fastify";
import fp from "fastify-plugin";
import jwt, { JwtPayload } from "jsonwebtoken";

export interface JWTPayload extends JwtPayload {
  userId: string;
}

const errorMessage = "Authentication failed";

// The server cannot check the token. Without the status code 500, the client
// gets a 401, which looks like an expired session.
const serverError = (cause: unknown) =>
  Object.assign(new Error("Could not check the token", { cause }), {
    statusCode: 500,
  });

export const verifyTokenPlugin: FastifyPluginAsync = fp(async (fastify) => {
  const verifyToken = async (req: FastifyRequest) => {
    const token = getTokenFromRequest(req);

    if (!token) {
      throw new Error(errorMessage);
    }

    const jwtSecret = process.env.JWT_SECRET;
    if (!jwtSecret) {
      const error = serverError(new Error("JWT secret not set"));
      captureException(error, { level: "fatal" });
      throw error;
    }

    let decoded: JWTPayload;
    try {
      decoded = jwt.verify(token, jwtSecret) as JWTPayload;
    } catch (err) {
      // An expired token is a normal case, so it is not reported.
      if (!(err instanceof jwt.TokenExpiredError)) {
        captureException(err, { level: "info" });
      }
      throw new Error(errorMessage, { cause: err });
    }

    if (!decoded.userId) {
      captureException(new Error("Invalid token structure"), {
        level: "info",
      });
      throw new Error(errorMessage);
    }

    let user: User | null;
    try {
      user = await fastify.prisma.user.findUnique({
        where: { id: decoded.userId },
      });
    } catch (err) {
      const error = serverError(err);
      captureException(error);
      throw error;
    }

    if (!user) {
      captureException(new Error("User not found"), { level: "info" });
      throw new Error(errorMessage);
    }

    req.user = {
      id: user.id,
    };
  };

  fastify.decorate("verifyToken", verifyToken);
});

export function getTokenFromRequest(req: FastifyRequest): string | undefined {
  let token: string | undefined;

  token = getTokenFromCookies(req);

  // Fallback to Authorization header if no cookie is found
  // Remove after FE migration to cookies
  if (!token) {
    token = getTokenFromAuthHeader(req);
  }
  return token;
}

function getTokenFromCookies(req: FastifyRequest): string | undefined {
  if (!req.cookies) return undefined;
  return req.cookies.token;
}

/* 
  Temporary: helper function to read token from Authorization header
  @deprecated Remove after FE migration to cookies
*/
function getTokenFromAuthHeader(req: FastifyRequest): string | undefined {
  const authHeader = req.headers.authorization;
  if (!authHeader) return undefined;
  return authHeader.startsWith("Bearer ") ? authHeader.slice(7) : authHeader;
}
