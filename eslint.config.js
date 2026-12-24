import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist", "built", "coverage"] },
  {
    files: ["**/*.{js,ts}"],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: { globals: globals.node },
    rules: {
      // A leading underscore marks a variable that is not used on purpose.
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      // This project uses `error.cause` for the kind of error, for example
      // "VALIDATION_ERROR". See src/controllers/controllers.md.
      "preserve-caught-error": "off",
    },
  },
  {
    files: ["app.ts", "src/**/*.ts"],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/await-thenable": "error",
      // An error in a promise without `await` does not reach the Fastify error
      // handler. Fastify itself waits for `reply` and for registered plugins.
      "@typescript-eslint/no-floating-promises": [
        "error",
        {
          allowForKnownSafePromises: [
            {
              from: "package",
              name: ["FastifyReply", "FastifyInstance"],
              package: "fastify",
            },
          ],
        },
      ],
      // `properties` is off because fastify-cron accepts an async `onTick`.
      "@typescript-eslint/no-misused-promises": [
        "error",
        { checksVoidReturn: { properties: false } },
      ],
    },
  },
  {
    // Test files use `any` for incomplete fake objects.
    files: ["**/*.test.ts"],
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
);
