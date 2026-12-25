import { captureException } from "@sentry/node";
import { FastifyReply, FastifyRequest } from "fastify";

import { getDashboardStats as getDashboardStatsForUser } from "../services/dashboard";
import { getInvestmentDashboard as getInvestmentDashboardForUser } from "../services/investments";
import {
  getReportDateRange,
  getUserDashboardReports,
} from "../services/reports";
import { ValidationError } from "../utils/validation-error";

export const getDashboardStats = async (
  req: FastifyRequest,
  reply: FastifyReply
) => {
  try {
    const { user, server } = req;
    const stats = await getDashboardStatsForUser(server.prisma, user.id);
    return reply.send(stats);
  } catch (error: unknown) {
    req.log.error(error, "Error fetching dashboard stats");
    captureException(error);
    return reply.status(500).send({ error: "Internal Server Error" });
  }
};

export const getDashboardReports = async (
  req: FastifyRequest<{
    Querystring: { startDate?: string; endDate?: string };
  }>,
  reply: FastifyReply
) => {
  try {
    const { user, server } = req;

    const { startDate, endDate } = req.query;

    if (!startDate || !endDate) {
      return reply
        .status(400)
        .send({ error: "startDate and endDate are required" });
    }

    const reports = await getUserDashboardReports(
      server.prisma,
      server.log,
      user.id,
      getReportDateRange(startDate, endDate)
    );

    return reply.send(reports);
  } catch (e: unknown) {
    req.log.error(e, "Error fetching dashboard reports");
    if (e instanceof ValidationError) {
      return reply.status(400).send({ error: e.message });
    }
    captureException(e);
    return reply.status(500).send({ error: "Internal Server Error" });
  }
};

export const getInvestmentDashboard = async (
  req: FastifyRequest,
  reply: FastifyReply
) => {
  try {
    const { user, server } = req;
    const data = await getInvestmentDashboardForUser({
      prisma: server.prisma,
      userId: user.id,
    });
    return reply.send(data);
  } catch (error: unknown) {
    req.log.error(error, "Error fetching investment dashboard");
    captureException(error);
    return reply.status(500).send({ error: "Internal Server Error" });
  }
};
