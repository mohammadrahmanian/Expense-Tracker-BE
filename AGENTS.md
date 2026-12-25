# Agent instructions

## Setup

```bash
npm ci
npx prisma generate
```

Run `npx prisma generate` again after each change to `prisma/schema.prisma` or
to the Prisma version. The types of the database models come from the generated
client. If it is missing or old, the type check shows many false errors.

Keep `prisma` and `@prisma/client` on the same version in `package-lock.json`.

## Validation

Before you say that a task is finished, run all of these commands:

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

- The task is finished only when all four commands pass on the final code. If
  you change the code after a check, run all four again.
- If a command fails, correct the cause, also when the error is older than your
  change. Do not disable a rule, skip a test, or hide a type error with `any`
  or `@ts-ignore` to make a command pass.
- If you cannot make a command pass or cannot run it, say so and show the
  output. Do not say that the task is finished.
- `npm run build` does not check types, so a successful build does not replace
  `npm run typecheck`.

The same checks run on each pull request (`.github/workflows/checks.yml`).
