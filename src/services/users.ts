import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";

import { PrismaClient, User } from "@prisma/client";
import { ValidationError } from "../utils/validation-error";

export const getUsers = async (prisma: PrismaClient) => {
  try {
    const users = await prisma.user.findMany();
    return users;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to fetch users: ${message}`, { cause: error });
  }
};

export const normalizeEmail = (email: string): string =>
  email.trim().toLowerCase();

export const createNewUser = async (
  prisma: PrismaClient,
  email: string,
  password: string,
  name?: string,
) => {
  const saltRounds = 10;
  let hashedPassword: string;
  try {
    hashedPassword = await bcrypt.hash(password, saltRounds);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to hash password: ${message}`, { cause: error });
  }

  try {
    const newUser = await prisma.user.create({
      data: {
        email: normalizeEmail(email),
        password: hashedPassword,
        name: name?.trim() || null,
      },
    });

    return newUser;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to create user: ${message}`, { cause: error });
  }
};

export const createJWTToken = (userId: string): string => {
  const jwtSecret = process.env.JWT_SECRET;
  if (!jwtSecret) {
    throw new Error("JWT secret environment variable is not set");
  }

  const token = jwt.sign(
    {
      userId: userId,
    },
    jwtSecret,
    { expiresIn: "7d" },
  );

  return token;
};

export const getUserByEmail = async (
  prisma: PrismaClient,
  email: string,
): Promise<User | null> => {
  try {
    const user = await prisma.user.findUnique({
      where: { email: normalizeEmail(email) },
    });
    return user;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to fetch user with email ${email}: ${message}`, {
      cause: error,
    });
  }
};

export const getUserById = async (
  prisma: PrismaClient,
  userId: string,
): Promise<User | null> => {
  try {
    const user = await prisma.user.findUnique({ where: { id: userId } });
    return user;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to fetch user with id ${userId}: ${message}`, {
      cause: error,
    });
  }
};

export const registerUser = async ({
  prisma,
  email,
  password,
  name,
}: {
  prisma: PrismaClient;
  email: string;
  password: string;
  name?: string;
}) => {
  const existingUser = await getUserByEmail(prisma, email);
  if (existingUser) {
    throw new ValidationError("A user with this email already exists.");
  }

  const user = await createNewUser(prisma, email, password, name);
  return { user, token: createJWTToken(user.id) };
};

/**
 * Checks the email and the password of a user.
 * @returns The user and a new token, or null if the email or the password is incorrect
 */
export const authenticateUser = async ({
  prisma,
  email,
  password,
}: {
  prisma: PrismaClient;
  email: string;
  password: string;
}) => {
  const user = await getUserByEmail(prisma, email);
  if (!user) return null;

  const isValidPassword = await bcrypt.compare(password, user.password);
  if (!isValidPassword) return null;

  return { user, token: createJWTToken(user.id) };
};
