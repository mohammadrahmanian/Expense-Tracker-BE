# AGENTS.md

These instructions are for AI agents that work on the Expense Tracker backend.
Read them before you change the code.

They put safety before speed. For very small tasks, use your judgment.

## 1. How to work

### Think before you write code

- Tell the user your assumptions. If you are not sure, ask.
- If a request can have more than one meaning, show the options. Do not select one silently.
- If there is a simpler solution, tell the user.
- If something is not clear, stop. Tell the user what is not clear.

### Keep the code simple

- Write the minimum code that solves the problem.
- Do not add functions or options that the user did not ask for.
- Do not make an abstraction for code that you use only one time.
- Do not handle errors that cannot occur.
- If 50 lines can do the work of 200 lines, write the code again.

### Change only what is necessary

- Make sure that each changed line has a direct relation to the request.
- Do not improve or refactor adjacent code, comments or format.
- Use the style of the code around your change.
- Remove the imports, variables and functions that your change made unnecessary.
- If you find other unused code, tell the user. Do not delete it.

### Work to a goal that you can check

Before you start, change the task into a result that you can check:

- For a new validation, write tests for incorrect inputs. Then make them pass.
- For a bug, write a test that shows the bug. Then make it pass.
- For a refactor, make sure that the tests pass before and after the change.

For a task with more than one step, write a short plan. Give a check for each step:

```
1. [Step] → verify: [check]
2. [Step] → verify: [check]
```

Do the work and the checks again until all the checks pass.

## 2. The project

This service is a REST API for personal finances. It has these functions:

- User accounts and login
- Transactions, and transaction import from CSV files
- Categories with parent and child levels
- Recurring transactions, which a daily cron job creates in production
- Dashboard data and reports
- An MCP server with OAuth, for AI clients

| Part | Technology |
| --- | --- |
| Language | TypeScript, ES modules |
| Web framework | Fastify 5 |
| Database | PostgreSQL with Prisma 6 |
| Login | JWT and bcrypt |
| Tests | Vitest |
| Linter | ESLint |
| Error reports | Sentry |

### Folders

| Path | Contents |
| --- | --- |
| `app.ts` | Start of the application: plugins, schemas, routes and cron jobs |
| `prisma/` | Database schema and migrations |
| `src/routes/` | Routes and their JSON schemas |
| `src/controllers/` | Code that reads the request and sends the response |
| `src/services/` | Business logic and database queries |
| `src/schemas/` | JSON schemas that more than one route uses |
| `src/jobs/` | Cron jobs |
| `src/mcp/` | MCP server, its tools and OAuth |
| `src/plugins/` | Fastify plugins for login and Prisma |
| `src/utils/` | Date calculations and the `ValidationError` class |
| `src/config/` | Constants |
| `src/types/` | TypeScript types |

Do not add a new folder without a good reason.

### Commands

| Command | Result |
| --- | --- |
| `npm run dev` | Starts the server and starts it again after each change |
| `npm test` | Runs all the tests one time |
| `npm run test:watch` | Runs the tests again after each change |
| `npm run lint` | Finds code problems with ESLint |
| `npx tsc --noEmit` | Finds type errors |
| `npm run build` | Builds the application into `dist/` |
| `npx prisma migrate dev` | Creates and applies a migration on the local database |

`.env.example` shows the environment variables. `PORT` (default 5000) and `HOST`
(default 0.0.0.0) are optional. The API documentation is at `/docs`.

### Checks

Run the linter, the tests, the type check and the build before you finish a task.
GitHub runs the same checks on each pull request.

The code has some old type errors. `KNOWN_ERRORS` in
`.github/workflows/checks.yml` gives their number. If you correct one, decrease
this number. Do not increase it.

A merge into `main` deploys to production. A push to `staging` deploys to staging.

## 3. Code rules

### Style

- Use arrow functions and `export const`.
- Use `async` and `await`.
- Put external imports first. Put internal imports after them.
- Use `camelCase` for variables and functions.
- Use `PascalCase` for types.
- Use `UPPER_SNAKE_CASE` for constants and environment variables.
- Use names that describe the content.
- Use the Prisma types for database records.
- Do not add new TypeScript errors.
- Before you write a new function, look for one that does the same work.

### Routes

- Start each API path with `/api`. `app.ts` adds this prefix.
- Write a JSON schema for the request and for each response status.
- Use `$ref` for shared schemas, for example `errorSchema#`.
- Protect each route that uses user data:

```typescript
fastify.get("/transactions", {
  ...getTransactionsOpts,
  preHandler: fastify.auth([fastify.verifyToken]),
});
```

### Controllers

Obey the rules in [controllers.md](src/controllers/controllers.md). It gives the
structure, the error responses and the status codes.

### Errors and logs

- Throw a `ValidationError` when the request breaks a rule. The client sees its message.
- When you catch an error and throw a new one, keep the first error in `cause`.
- In a log call, put the error before the text. If not, the log loses the error:

```typescript
req.log.error(error, "Error creating user");
```

### Security

- Use `req.user.id` to identify the user. `verifyToken` sets this value.
- Filter each query for user data by `userId`.
- Make sure that the user owns a record before you change or delete it.
- Take only the permitted fields from the request body.
- Do not send internal error details to the client.

### Database

- To change the database schema, create a migration.
- After a schema change, update the related types, JSON schemas and tests.
- Use `connect` to set a relation.
- Use a database transaction when related writes must succeed together.
- Add an index for the fields that queries filter frequently.
- Do not run a query in a loop if one query can get all the data.
- Money amounts have the type `Decimal(10, 2)`.

### API changes

- Keep the API compatible with current clients when possible.
- If a change is not compatible, tell the user before you make it.

## 4. Business rules

### Transactions and categories

- The type of a transaction must be the same as the type of its category.
- A category name must be unique for each user.
- `src/config/constants.ts` gives the maximum number of category levels.

### CSV import

- The path is `POST /api/transactions/upload`.
- The file must be a CSV file of 10 MB or less.
- The columns must be in this order: `type`, `date`, `amount`, `category`, `title`.
- The date format is `dd.MM.yyyy`.
- Do not include a header line. The import counts it as a failed record.
- If a category does not exist, the import creates it.
- If a record is incorrect, the import counts it as failed and continues.

```csv
expense,15.01.2024,25.50,Groceries,Weekly shopping
income,16.01.2024,3000.00,Salary,Monthly salary
```

### Recurring transactions

- The frequency is `DAILY`, `WEEKLY`, `MONTHLY` or `YEARLY`.
- `src/utils/helpers.ts` calculates the next date.
- If a month does not have the start day, use the last day of that month.
- When a later month has the start day, use the start day again.
- Example: 31 January, 28 or 29 February, 31 March.

## 5. Tests

Always use the `behavior-tests` skill before you add, change or review a test. If your
tool cannot start skills, read
[SKILL.md](.claude/skills/behavior-tests/SKILL.md) and obey it.

- Put the test file adjacent to the source file. Use the suffix `.test.ts`.
- Start each test name with "should".
- Test the behavior, not the implementation. If the internal code changes and the
  behavior stays the same, the test must still pass.
- Break the behavior in the source code to prove that each new test can fail. Then
  restore the code.
- Include incorrect inputs and limit values.
- For dates, include leap years and the last days of months.
