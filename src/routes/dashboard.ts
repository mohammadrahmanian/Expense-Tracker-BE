import { FastifyInstance } from "fastify";
import {
  getDashboardReports,
  getDashboardStats,
  getInvestmentDashboard,
} from "../controllers/dashboard";

const getDashboardStatsOpts = {
  schema: {
    response: {
      200: {
        type: "object",
        properties: {
          totalIncome: {
            type: "number",
            description: "Total income from all INCOME transactions",
          },
          totalExpenses: {
            type: "number",
            description: "Total expenses from all EXPENSE transactions",
          },
          currentBalance: {
            type: "number",
            description:
              "Current balance calculated as total income minus total expenses",
          },
          monthlyIncome: {
            type: "number",
            description: "Total income for the current month",
          },
          monthlyExpenses: {
            type: "number",
            description: "Total expenses for the current month",
          },
          monthlySaving: {
            type: "number",
            description:
              "Monthly saving calculated as monthly income minus monthly expenses",
          },
        },
        required: ["totalIncome", "totalExpenses"],
      },
      500: { $ref: "errorSchema#" },
    },
  },
  handler: getDashboardStats,
};

const getDashboardReportsOpts = {
  schema: {
    querystring: {
      type: "object",
      properties: {
        startDate: { type: "string", format: "date" },
        endDate: { type: "string", format: "date" },
      },
      required: ["startDate", "endDate"],
    },
    response: {
      200: {
        type: "object",
        properties: {
          summary: {
            type: "object",
            properties: {
              totalIncome: { type: "number", example: 50000 },
              totalExpenses: { type: "number", example: 35000 },
              netSavings: { type: "number", example: 15000 },
            },
            description: "Summary report of the dashboard",
          },
          monthlyData: {
            type: "array",
            items: {
              type: "object",
              properties: {
                month: { type: "string", example: "2024-08" },
                monthLabel: { type: "string", example: "Aug 2024" },
                income: {
                  type: "object",
                  properties: {
                    total: { type: "number", example: 11200 },
                    categories: {
                      type: "object",
                      additionalProperties: { type: "number" },
                    },
                  },
                },
                expenses: {
                  type: "object",
                  properties: {
                    total: { type: "number", example: 6200 },
                    categories: {
                      type: "object",
                      additionalProperties: { type: "number" },
                    },
                  },
                },
                savings: { type: "number", example: 2300 },
              },
            },
          },
          categoryBreakdown: {
            type: "object",
            properties: {
              expenses: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    categoryId: { type: "string", example: "cat-123" },
                    categoryName: { type: "string", example: "Food & Dining" },
                    color: { type: "string", example: "#FF6B6B" },
                    amount: { type: "number", example: 12500 },
                  },
                },
              },
              income: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    categoryId: { type: "string", example: "cat-456" },
                    categoryName: { type: "string", example: "Salary" },
                    color: { type: "string", example: "#4ECDC4" },
                    amount: { type: "number", example: 30000 },
                  },
                },
              },
            },
          },
        },
      },
      400: { $ref: "errorSchema#" },
      500: { $ref: "errorSchema#" },
    },
  },
  handler: getDashboardReports,
};

const getInvestmentDashboardOpts = {
  schema: {
    response: {
      200: {
        type: "object",
        properties: {
          summary: {
            type: "object",
            properties: {
              totalInvestedEur: { type: "number" },
              pricedCostBasisEur: {
                type: "number",
                description:
                  "Cost of the holdings that have a price; compare it with currentValueEur",
              },
              currentValueEur: { type: "number" },
              unrealizedGainEur: { type: "number" },
              unrealizedGainPct: { type: ["number", "null"] },
              realizedGainEur: { type: "number" },
              valuationComplete: {
                type: "boolean",
                description:
                  "False when some held assets have no cached price yet",
              },
            },
          },
          holdings: {
            type: "array",
            items: {
              type: "object",
              properties: {
                assetId: { type: "string" },
                symbol: { type: "string" },
                name: { type: "string" },
                assetClass: {
                  type: "string",
                  enum: ["CRYPTO", "ETF", "COMMODITY"],
                },
                quantity: { type: "number" },
                averageCostEur: { type: ["number", "null"] },
                costBasisEur: { type: "number" },
                latestPriceEur: { type: ["number", "null"] },
                currentValueEur: { type: ["number", "null"] },
                unrealizedGainEur: { type: ["number", "null"] },
                unrealizedGainPct: { type: ["number", "null"] },
                realizedGainEur: { type: "number" },
              },
            },
          },
          byClass: {
            type: "array",
            items: {
              type: "object",
              properties: {
                assetClass: {
                  type: "string",
                  enum: ["CRYPTO", "ETF", "COMMODITY"],
                },
                costBasisEur: { type: "number" },
                pricedCostBasisEur: { type: "number" },
                currentValueEur: { type: "number" },
                unrealizedGainEur: { type: "number" },
              },
            },
          },
        },
      },
      500: { $ref: "errorSchema#" },
    },
  },
  handler: getInvestmentDashboard,
};

export const dashboardRoutes = (fastify: FastifyInstance, options, done) => {
  fastify.get("/dashboard/stats", {
    ...getDashboardStatsOpts,
    preHandler: fastify.auth([fastify.verifyToken]),
  });

  fastify.get("/dashboard/reports", {
    ...getDashboardReportsOpts,
    preHandler: fastify.auth([fastify.verifyToken]),
  });

  fastify.get("/dashboard/investments", {
    ...getInvestmentDashboardOpts,
    preHandler: fastify.auth([fastify.verifyToken]),
  });

  done();
};
