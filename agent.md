# AI Agent Guidelines for Expense Tracker Backend

This document serves as a comprehensive guide for AI agents working on the Expense Tracker Backend service. Read this document thoroughly before making any changes to understand the project structure, coding standards, and best practices.

## Project Overview

This is a **Fastify-based Node.js backend service** for an expense tracking application. The service provides RESTful APIs for managing users, transactions, categories, and recurring transactions with PostgreSQL as the database and Prisma as the ORM.

### Core Features
- User authentication with JWT tokens
- Transaction management (CRUD operations)
- Category management with hierarchical support
- Recurring transaction scheduling
- CSV transaction import functionality
- Dashboard analytics
- RESTful API with OpenAPI/Swagger documentation

## Technology Stack

### Runtime & Framework
- **Node.js** with **TypeScript** (ES modules)
- **Fastify** v5.x as the web framework
- **tsx** for TypeScript execution in development
- **Vitest** for testing

### Database & ORM
- **PostgreSQL** as the primary database
- **Prisma** as the ORM with migrations
- Connection via environment variable `DATABASE_URL`

### Authentication & Security
- **JWT** tokens for authentication
- **bcrypt** for password hashing
- **@fastify/auth** for authentication middleware
- **@fastify/cors** for CORS handling

### Documentation & API
- **@fastify/swagger** for OpenAPI documentation
- **@fastify/swagger-ui** for interactive API docs
- Available at `/docs` endpoint

### File Processing
- **@fastify/multipart** for file uploads (10MB limit)
- **csv-parse** for CSV transaction imports

### Utilities
- **date-fns** for date manipulation
- **uuid** for unique identifier generation
- **tsafe** for type safety utilities

## Project Structure

```
├── app.ts                          # Main application entry point
├── package.json                    # Dependencies and scripts
├── tsconfig.json                   # TypeScript configuration
├── prisma/
│   ├── schema.prisma              # Database schema definition
│   └── migrations/                # Database migration files
└── src/
    ├── types/                     # TypeScript type definitions
    │   ├── category.ts
    │   ├── fastify.d.ts          # Fastify module augmentation
    │   └── user.ts
    ├── config/
    │   └── constants.ts          # Application constants
    ├── plugins/                   # Fastify plugins
    │   ├── auth.ts              # Authentication plugin
    │   └── prisma.ts            # Prisma plugin
    ├── utils/                     # Utility functions
    │   ├── helpers.ts           # General helper functions
    │   ├── sanitizers.ts        # Data sanitization
    │   ├── validators.ts        # Validation functions
    │   └── helpers.test.ts      # Unit tests
    ├── schemas/                   # JSON schemas for validation
    │   ├── category.ts
    │   ├── error.ts
    │   ├── transaction.ts
    │   └── user.ts
    ├── controllers/               # Business logic controllers
    │   ├── categories.ts
    │   ├── dashboard.ts
    │   ├── recurring-transactions.ts
    │   ├── transactions.ts
    │   └── users.ts
    └── routes/                    # Route definitions
        ├── categories.ts
        ├── dashboard.ts
        ├── transactions.ts
        └── users.ts
```

## Coding Style & Conventions

### TypeScript Configuration
- Target: **ES2022**
- Module: **ES2020** (ES modules)
- Module resolution: **bundler**
- Strict mode enabled
- Output directory: `./built`

### Code Style Standards

#### Import Organization
```typescript
// 1. External dependencies (grouped by source)
import { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Transaction } from "@prisma/client";

// 2. Internal imports (relative paths)
import { validateRecord } from "../utils/validators";
import { createRecurringTransaction } from "./recurring-transactions";
```

#### Function Declarations
- Use **arrow functions** for route handlers and utilities
- Use **async/await** pattern (no Promises or callbacks)
- Export functions using `export const functionName`

```typescript
export const getTransactions: RouteHandlerMethod = async (
  req: FastifyRequest,
  reply: FastifyReply
) => {
  // Implementation
};
```

#### Type Definitions
- Define request parameter types inline or as interfaces
- Use Prisma-generated types for database entities
- Extend Fastify types through module augmentation

```typescript
type RequestParams = {
  id: string;
};

// Fastify module augmentation
declare module "fastify" {
  interface FastifyInstance {
    prisma: PrismaClient;
    verifyToken: (request: FastifyRequest) => Promise<void>;
  }
}
```

#### Error Handling Pattern
```typescript
try {
  // Business logic
  const result = await server.prisma.transaction.findMany();
  return reply.send(result);
} catch (error) {
  server.log.error("Error description:", error);
  return reply.code(500).send({
    error: "Internal Server Error",
  });
}
```

#### Variable Naming
- Use **camelCase** for variables and functions
- Use **PascalCase** for types and interfaces
- Use **UPPER_SNAKE_CASE** for constants and environment variables
- Descriptive names over short names

#### Validation and Sanitization
- Extract only allowed fields from request bodies to prevent over-posting
- Use utility functions for validation (`validateRecord`, `validateTransactionWithCategory`)
- Validate user ownership for all user-scoped operations

```typescript
const { title, amount, type, description, categoryId } = req.body;
const allowedFields = { title, amount, type, description };
```

## Database Architecture

### Core Models

#### User Model
- Primary key: `id` (cuid)
- Unique email with index
- Soft delete support (`isDeleted`, `deletedAt`)
- Relationships: categories, transactions, recurringTransactions

#### Transaction Model
- Decimal precision: `Decimal(10, 2)` for amounts
- Required fields: `amount`, `title`, `type`, `userId`, `categoryId`
- Indexed fields: `userId`, `categoryId`, `date`, `type`
- Relationships: user, category

#### Category Model
- Hierarchical structure with `parentId` self-reference
- Type constraint: `INCOME` or `EXPENSE`
- Unique constraint: `(name, userId)`
- Relationships: parent, children, transactions, recurringTransactions

#### Recurring Transaction Model
- Frequency enum: `DAILY`, `WEEKLY`, `MONTHLY`, `YEARLY`
- Date tracking: `startDate`, `endDate`, `nextOccurrence`
- Active/inactive state management
- Complex date calculation logic in helpers

### Database Best Practices
- Always filter by `userId` for data isolation
- Use Prisma's `connect` pattern for relationships
- Implement proper indexing for query performance
- Use transactions for multi-table operations when needed

## API Design Patterns

### Route Structure
Routes follow RESTful conventions with `/api` prefix:
- `GET /api/transactions` - List user's transactions
- `GET /api/transactions/:id` - Get specific transaction
- `POST /api/transactions` - Create new transaction
- `PUT /api/transactions/:id` - Update transaction
- `DELETE /api/transactions/:id` - Delete transaction
- `POST /api/transactions/upload` - CSV import

### Route Definition Pattern
```typescript
export const transactionsRoutes = (fastify: FastifyInstance, options, done) => {
  fastify.get("/transactions", {
    ...getTransactionsOpts,
    preHandler: fastify.auth([fastify.verifyToken]),
  });
  done();
};
```

### Schema Validation
- Define option objects with schema validation
- Reference shared schemas using `$ref` notation
- Separate response schemas by status code
- Validate both request body and parameters

```typescript
const createTransactionOpts = {
  schema: {
    body: {
      type: "object",
      required: ["title", "amount", "date", "categoryId", "type"],
      properties: {
        title: { $ref: "transactionSchema#/properties/title" },
        // ... other properties
      },
    },
    response: {
      201: { $ref: "transactionSchema#" },
      400: { $ref: "errorSchema#" },
    },
  },
  handler: createTransaction,
};
```

### Authentication Flow
1. All protected routes use `preHandler: fastify.auth([fastify.verifyToken])`
2. Token verification extracts user information
3. Controllers access user via `req.user.id`
4. All database queries filtered by user ID

## Testing Standards

### Framework & Setup
- **Vitest** as the testing framework
- Test files use `.test.ts` suffix
- Located alongside source files in `src/utils/`

### Test Structure
```typescript
import { describe, expect, test } from "vitest";

describe("functionName", () => {
  describe("specific scenario", () => {
    test("should do expected behavior", () => {
      // Arrange
      const input = // setup

      // Act
      const result = functionUnderTest(input);

      // Assert
      expect(result).toBe(expected);
    });
  });
});
```

### Test Coverage Focus
- **Edge cases**: Boundary conditions, leap years, month transitions
- **Error scenarios**: Invalid inputs, malformed data
- **Business logic**: Date calculations, recurring patterns
- **Multi-step sequences**: Progressive date calculations

### Running Tests
```bash
npm test        # Run tests in watch mode
npm run test    # Same as above
```

## Security & Validation

### Authentication Security
- JWT tokens required for all protected endpoints
- Token verification includes user existence check
- User context attached to request object
- Automatic user filtering in database queries

### Input Validation
- Extract only allowed fields from request bodies
- Type validation using JSON schemas
- Business rule validation (transaction type vs category type)
- File upload restrictions (CSV only, 10MB limit)

### Data Sanitization
- Trim string inputs
- Normalize amounts (comma to decimal conversion)
- Date format standardization
- User ownership validation for all operations

## Environment Configuration

### Required Environment Variables
```bash
DATABASE_URL=postgresql://...    # PostgreSQL connection string
JWT_SECRET=your_secret_here     # JWT signing secret
PORT=5000                       # Server port (optional)
HOST=0.0.0.0                   # Server host (optional)
```

### Development Scripts
```bash
npm run dev     # Start development server with watch mode
npm start       # Start production server
npm test        # Run tests in watch mode
```

## File Upload & Processing

### CSV Import Functionality
- Endpoint: `POST /api/transactions/upload`
- File type restriction: `text/csv`
- Size limit: 10MB
- Expected columns: `type`, `date`, `amount`, `category`, `title`
- Automatic category creation if not exists
- Batch processing with success/failure reporting

### CSV Format Requirements
```csv
type,date,amount,category,title
expense,15.01.2024,25.50,Groceries,Weekly shopping
income,16.01.2024,3000.00,Salary,Monthly salary
```

## Recurring Transactions

### Date Calculation Logic
Complex date arithmetic in `src/utils/helpers.ts`:
- **DAILY**: Simple day addition
- **WEEKLY**: 7-day intervals
- **MONTHLY**: Same day of month with overflow handling
- **YEARLY**: Same date with leap year considerations

### Edge Case Handling
- February leap year transitions
- Month-end overflow (Jan 31 → Feb 28/29)
- Return to original date when possible
- Comprehensive test coverage for all scenarios

## Development Best Practices

### Code Organization
1. **Controllers**: Pure business logic, no direct Fastify coupling
2. **Routes**: Schema definitions and handler registration
3. **Plugins**: Reusable Fastify extensions
4. **Utils**: Pure functions for calculations and validation
5. **Schemas**: JSON schema definitions for validation

### Error Handling
- Consistent error response format
- Proper HTTP status codes
- Detailed logging for debugging
- Graceful fallbacks where appropriate

### Database Operations
- Always include user context in queries
- Use Prisma's type-safe query builders
- Implement proper error handling for constraint violations
- Consider transaction boundaries for multi-table operations

### Performance Considerations
- Database indexes on frequently queried fields
- Efficient query patterns (avoid N+1)
- File size limits for uploads
- Pagination for large datasets (implement as needed)

## API Documentation

### Swagger/OpenAPI
- Interactive documentation at `/docs`
- Schema references for consistent types
- Request/response examples
- Error response documentation

### Schema Management
- Centralized schema definitions in `src/schemas/`
- Shared between validation and documentation
- Consistent error response formats

## Common Patterns & Anti-Patterns

### ✅ DO
- Filter all queries by `userId` for data isolation
- Use TypeScript strict mode and proper typing
- Implement comprehensive error handling
- Write descriptive commit messages
- Follow the established folder structure
- Use existing utility functions
- Validate business rules (transaction type = category type)

### ❌ DON'T
- Bypass authentication for any data operations
- Allow users to access other users' data
- Ignore TypeScript errors
- Create new folders without justification
- Duplicate validation logic
- Expose internal error details to clients
- Modify core database schema without migration

## Migration Guidelines

### Database Changes
1. Create Prisma migration: `npx prisma migrate dev`
2. Update related TypeScript types
3. Update JSON schemas if needed
4. Update API documentation
5. Add/update tests for new functionality

### API Changes
1. Maintain backward compatibility when possible
2. Version breaking changes appropriately
3. Update OpenAPI documentation
4. Update integration tests
5. Consider deprecation timeline for removed features

## Getting Started Checklist

Before making any changes, ensure you:
- [ ] Read this entire document
- [ ] Understand the project structure
- [ ] Set up required environment variables
- [ ] Can run the application locally
- [ ] Can run the test suite
- [ ] Understand the authentication flow
- [ ] Review existing code in the area you'll modify
- [ ] Understand the database schema relationships

## Questions & Clarifications

If you encounter any ambiguities or need clarification on:
- Business rules or requirements
- Database schema relationships
- API behavior expectations
- Testing requirements
- Performance considerations

Ask for clarification before proceeding with implementation to ensure alignment with project standards and requirements.