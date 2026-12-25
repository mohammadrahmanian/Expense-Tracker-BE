import { Category } from "@prisma/client";
import { describe, expect, test } from "vitest";
import { getChildrenDepth, getUserCategories } from "./categories";

describe("getChildrenDepth", () => {
  test("should return the correct depth for a category with no children", () => {
    const category: Category & { children: Category[] } = {
      id: "1",
      name: "Root Category",
      depth: 0,
      type: "EXPENSE",
      userId: "user1",
      icon: null,
      color: null,
      description: null,
      budgetAmount: null,
      budgetPeriod: null,
      parentId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      children: [],
    };
    expect(getChildrenDepth(category)).toBe(0);
  });
});

describe("getUserCategories", () => {
  const withChildren = (level: number, include) => ({
    id: `level-${level}`,
    ...(include.children
      ? { children: [withChildren(level + 1, include.children.include)] }
      : {}),
  });

  const prisma = {
    category: { findMany: async ({ include }) => [withChildren(0, include)] },
  } as never;

  const countChildLevels = (category): number =>
    category.children ? 1 + countChildLevels(category.children[0]) : 0;

  test.each([
    [undefined, 3],
    [0, 0],
    [2, 2],
    [3, 3],
    [4, 3],
  ])("should return the permitted child levels for depth %s", async (depth, levels) => {
    const [category] = await getUserCategories({ prisma, userId: "jane", depth });

    expect(countChildLevels(category)).toBe(levels);
  });
});
