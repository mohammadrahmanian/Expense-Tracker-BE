import { beforeEach, describe, expect, test, vi } from "vitest";

import { createTransactionFromRecurringTransaction } from "./recurring-transactions";

vi.mock("@sentry/node", () => ({ captureException: vi.fn() }));

const recurring = (id: string) => ({
  id,
  title: id,
  amount: 10,
  type: "EXPENSE",
  description: null,
  userId: "user-1",
  categoryId: "category-1",
  recurrenceFrequency: "DAILY",
  startDate: new Date("2026-01-05"),
  nextOccurrence: new Date("2026-01-05"),
});

describe("recurring transactions job", () => {
  const log = { error: vi.fn() };
  let created: string[];
  let nextDates: Record<string, Date>;
  let findMany: () => Promise<ReturnType<typeof recurring>[]>;

  beforeEach(() => {
    log.error.mockReset();
    created = [];
    nextDates = {};
    findMany = async () => [recurring("rent"), recurring("gym")];
  });

  const run = (failing: { create?: string; update?: string; commit?: string } = {}) => {
    const database = (writes: (() => void)[], titles: string[]) => ({
      transaction: {
        create: async ({ data }: any) => {
          if (data.title === failing.create) throw new Error("insert failed");
          titles.push(data.title);
          writes.push(() => created.push(data.title));
          return data;
        },
      },
      recurringTransaction: {
        update: async ({ where, data }: any) => {
          if (where.id === failing.update) throw new Error("update failed");
          writes.push(() => (nextDates[where.id] = data.nextOccurrence));
        },
      },
    });
    const prisma = {
      recurringTransaction: { findMany: () => findMany() },
      // As in a real database, the writes are saved only when all succeed.
      $transaction: async (callback: any) => {
        const writes: (() => void)[] = [];
        const titles: string[] = [];
        await callback(database(writes, titles));
        if (titles.includes(failing.commit!)) throw new Error("commit failed");
        writes.forEach((write) => write());
      },
    };
    return createTransactionFromRecurringTransaction({
      prisma: prisma as any,
      log: log as any,
    });
  };

  test("should create each due transaction and move it to its next date", async () => {
    await run();

    expect(created).toEqual(["rent", "gym"]);
    expect(nextDates).toEqual({
      rent: new Date("2026-01-06"),
      gym: new Date("2026-01-06"),
    });
  });

  test.each(["create", "update", "commit"])(
    "should save nothing for a transaction when its %s fails, and create the others",
    async (step) => {
      await run({ [step]: "rent" });

      expect(created).toEqual(["gym"]);
      expect(nextDates).toEqual({ gym: new Date("2026-01-06") });
      expect(log.error).toHaveBeenCalledWith(expect.stringContaining("rent"));
    },
  );

  test("should log the error and stop when the database is not available", async () => {
    findMany = async () => {
      throw new Error("no connection");
    };

    await run();

    expect(created).toEqual([]);
    expect(log.error).toHaveBeenCalledWith(
      expect.stringContaining("no connection"),
    );
  });
});
