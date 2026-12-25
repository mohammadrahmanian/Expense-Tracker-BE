import { PrismaClient } from "@prisma/client";

import { FastifyBaseLogger } from "fastify";
import { ValidationError } from "../utils/validation-error";

/**
 * Converts the dates of a report into a range that includes both full days (UTC).
 * @throws A ValidationError if a date is not valid or the start is after the end
 */
export const getReportDateRange = (startDate: string, endDate: string) => {
  const start = new Date(startDate);
  start.setUTCHours(0, 0, 0, 0);
  const end = new Date(endDate);
  end.setUTCHours(23, 59, 59, 999);

  if (isNaN(start.getTime())) {
    throw new ValidationError("Invalid startDate format");
  }

  if (isNaN(end.getTime())) {
    throw new ValidationError("Invalid endDate format");
  }

  if (start > end) {
    throw new ValidationError("startDate cannot be after endDate");
  }

  return { startDate: start, endDate: end };
};

export const getUserDashboardReports = async (
  prisma: PrismaClient,
  logger: FastifyBaseLogger,
  userId: string,
  { startDate, endDate }: { startDate: Date; endDate: Date }
) => {
  try {
    const transactions = await prisma.transaction.findMany({
      where: {
        userId,
        date: {
          gte: startDate,
          lte: endDate,
        },
      },
      select: {
        category: { select: { name: true, color: true } },
        categoryId: true,
        type: true,
        amount: true,
        date: true,
      },
    });

    const totalIncome = transactions
      .filter((tx) => tx.type === "INCOME")
      .reduce((sum, tx) => sum + tx.amount.toNumber(), 0);

    const totalExpenses = transactions
      .filter((tx) => tx.type === "EXPENSE")
      .reduce((sum, tx) => sum + tx.amount.toNumber(), 0);

    const categoryBreakdown: {
      income: {
        categoryId: string;
        categoryName: string;
        color: string;
        amount: number;
      }[];
      expenses: {
        categoryId: string;
        categoryName: string;
        color: string;
        amount: number;
      }[];
    } = {
      income: [],
      expenses: [],
    };

    transactions.forEach((tx) => {
      const { categoryId, category } = tx;

      if (!category) {
        logger.warn(
          `Transaction has null or invalid category reference, skipping: ${categoryId}`
        );
        return;
      }

      const targetArray =
        tx.type === "INCOME"
          ? categoryBreakdown.income
          : categoryBreakdown.expenses;

      const existingCategory = targetArray.find(
        (cat) => cat.categoryId === categoryId
      );

      if (existingCategory) {
        existingCategory.amount += tx.amount.toNumber();
      } else {
        targetArray.push({
          categoryId,
          categoryName: category.name,
          color: category.color ?? "#808080",
          amount: tx.amount.toNumber(),
        });
      }
    });

    const monthlyData: {
      month: string;
      monthLabel: string;
      income: {
        total: number;
        categories: { [categoryId: string]: number };
      };
      expenses: {
        total: number;
        categories: { [categoryId: string]: number };
      };
      savings: number;
    }[] = [];

    transactions.forEach((tx) => {
      const year = tx.date.getUTCFullYear();
      const monthNum = tx.date.getUTCMonth() + 1;
      const month = `${year}-${String(monthNum).padStart(2, "0")}`;
      const monthLabel = new Date(
        Date.UTC(year, monthNum - 1, 1)
      ).toLocaleString("en-US", {
        month: "short",
        year: "numeric",
        timeZone: "UTC",
      });

      let monthlyEntry = monthlyData.find((entry) => entry.month === month);
      if (!monthlyEntry) {
        monthlyEntry = {
          month,
          monthLabel,
          income: {
            total: 0,
            categories: {},
          },
          expenses: {
            total: 0,
            categories: {},
          },
          savings: 0,
        };
        monthlyData.push(monthlyEntry);
      }

      const amt = tx.amount.toNumber();
      const catKey = tx.categoryId ?? "uncategorized";
      if (tx.type === "INCOME") {
        monthlyEntry.income.total += amt;
        monthlyEntry.income.categories[catKey] =
          (monthlyEntry.income.categories[catKey] || 0) + amt;
      } else {
        monthlyEntry.expenses.total += amt;
        monthlyEntry.expenses.categories[catKey] =
          (monthlyEntry.expenses.categories[catKey] || 0) + amt;
      }

      monthlyEntry.savings =
        monthlyEntry.income.total - monthlyEntry.expenses.total;
    });
    monthlyData.sort((a, b) => a.month.localeCompare(b.month));

    return {
      summary: {
        totalIncome: totalIncome,
        totalExpenses: totalExpenses,
        netSavings: totalIncome - totalExpenses,
      },
      monthlyData,
      categoryBreakdown: categoryBreakdown,
    };
  } catch (e) {
    logger.error(e, "Error fetching user dashboard reports");
    throw new Error("Failed to fetch user dashboard reports", { cause: e });
  }
};
