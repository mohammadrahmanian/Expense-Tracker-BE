---
name: behavior-tests
description: >-
  Write tests that examine behavior, not implementation. Use before you add,
  change or review any test (route, service, job, plugin, MCP tool, helper or
  regression test), when a task includes tests, when a test fails after a
  refactor, or when the user runs /behavior-tests.
---

# Behavior tests

A test must examine what the code does for its user. A test must not examine how the code does it.

**The refactor rule:** if a person changes the internal code and the behavior stays the same, the test must still pass. If the behavior breaks, the test must fail.

## Procedure

1. **Name the user of the code.** The user is an API client, an AI client of the MCP server, the scheduler that starts a job, a caller of a helper, or a person who reads the logs or Sentry.
2. **Write the behavior as one sentence** before you write code: "When <situation>, <the user> gets <result>." Do not name an internal function, a Prisma function or a variable in the sentence. If you cannot write the sentence, do not write the test.
3. **Select the entry point.** Use the same entry point as the user. See the table below.
4. **Replace only the external boundary.** See "What to replace".
5. **Do the action** as the user does it.
6. **Examine the result** that the user can see: the status code, the body, the cookies, the saved data, the log or the error report.
7. **Prove that the test can fail.** Break the behavior in the source code and run the test. The test must fail for the correct reason. Then restore the source code. Do this for each new test.
8. **Do the self-check** at the end of this file.

## Entry points

| Code                             | Entry point in the test                                     |
| -------------------------------- | ----------------------------------------------------------- |
| Routes, controllers and services | `app.inject` with a request to the route                    |
| Plugins                          | `app.inject` with a request to a route that uses the plugin |
| Jobs                             | The exported function of the job                            |
| MCP tools                        | A call to the tool through the MCP server                   |
| Helpers and other pure functions | The exported function                                       |

Test a service directly only if no route shows the behavior.

## What to replace

| Part                                                   | In the test                                                                                |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| Our routes, schemas, controllers, services and helpers | Use the real code                                                                          |
| Fastify, its plugins, bcrypt and JWT                   | Use the real library                                                                       |
| The database                                           | Use a fake Prisma client that keeps its rows in memory                                     |
| Sentry                                                 | `vi.mock("@sentry/node", () => ({ captureException: vi.fn() }))`                           |
| The log                                                | Give Fastify a `logger` with a `stream` that keeps the lines                               |
| The login                                              | Decorate `verifyToken`, unless the test examines the login                                 |
| Time                                                   | Use `vi.useFakeTimers()` and `vi.setSystemTime()`, and `vi.useRealTimers()` after the test |
| Environment variables                                  | Use `vi.stubEnv()`, and `vi.unstubAllEnvs()` after the test                                |

`src/routes/transactions.test.ts` shows the fake Prisma client. `src/routes/users.test.ts` shows the log.

Do not mock our own code. If a test is not possible without such a mock, stop and tell the user the reason.

### The fake Prisma client

- Obey the filters of the query, for example `userId`. If the fake ignores a filter, the test cannot find a missing ownership check.
- Give the code in `$transaction` a separate client. Undo only the writes of that client when the code fails. If not, the test cannot find a write that bypasses the database transaction.
- To cause a database error, replace one function of the fake with a function that throws.
- The fake does not prove SQL, constraints, migrations or real rollback. If the behavior depends on them, do not claim that the test proves it. Tell the user, and ask before you add a test with a real database, because CI has no database.

## What to examine

| Do not examine                                | Examine                                                               |
| --------------------------------------------- | --------------------------------------------------------------------- |
| A service or a Prisma function was called     | The response, and the data that a later request returns               |
| The arguments of a Prisma query               | The records that the user gets, and the records the user must not get |
| The number or the order of queries            | The final result                                                      |
| The class or the `cause` of an internal error | The status code and the message that the client gets                  |
| A large snapshot                              | The specific values that are important                                |

An error report to Sentry goes out of the service. Thus, `expect(captureException).toHaveBeenCalled()` is correct. The same check on an internal function is not correct.

## Example

```typescript
// ❌ Implementation: fails if the service uses a different query
await post({ title: "Rent" });
expect(prisma.transaction.create).toHaveBeenCalledWith({
  data: expect.anything(),
});

// ✅ Behavior: the user can get the transaction that they created
const response = await post({ title: "Rent" });
expect(response.statusCode).toBe(201);
const created = await get(`/transactions/${response.json().id}`);
expect(created.json()).toMatchObject({ title: "Rent" });
```

## Test names

Start with "should". Write the result and the situation. Do not write the name of an internal function.

- ❌ `should call createUserRecurringTransaction in $transaction`
- ✅ `should save nothing when the recurring transaction fails`

A test of a pure function can use the function name in `describe`. The `test` text must give the behavior.

## Security and negative tests

A test that something is absent can pass for the wrong reason. Always examine two things:

1. The action occurred. For example, the log contains the database error.
2. The secret data is absent. For example, the log does not contain the email address.

For each route that uses user data, include a record of a different user. Examine that the user cannot read, change or delete it.

## Existing tests

If you change an existing test that examines implementation, correct that test. Do not rewrite other tests unless the user asks. Tell the user about them.

If a test fails after a refactor and the behavior is the same, the test is wrong. If the behavior is different, the code is wrong. Find out which one is true before you change the test. Never make a test weaker only to make it pass.

## Self-check

- [ ] Each test name gives a result and a situation.
- [ ] The test stays correct if we replace an internal function or change a query.
- [ ] Only external boundaries are replaced.
- [ ] No check looks at internal calls, query arguments or library objects.
- [ ] I saw each new test fail when I broke the behavior.
- [ ] `npm run lint`, `npm test`, `npx tsc --noEmit` and `npm run build` give the result that `AGENTS.md` requires.

In the final message, tell the user which behaviors the tests examine and which faults you used to prove them.
