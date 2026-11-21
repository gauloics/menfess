---
trigger: always_on
description: Guidelines for consulting official X/Twitter API documentation via the x-docs MCP server.
---

# X/Twitter API Documentation & Verification Rule

In this project (`menfess`), the core integration revolves around the X (Twitter) API. Because the API specifications, endpoints, payload formats, and rate limits frequently evolve, you MUST follow these guidelines to determine when to use the `x-docs` MCP server.

## 1. Decision Flow: Does this task require `x-docs`?

Before generating code, modifying existing endpoints, or answering questions, evaluate:
**"Does this task involve or touch the Twitter / X API specification, endpoints, parameters, or payloads?"**

### ✅ YES — Use `x-docs` IMMEDIATELY:
You **MUST** invoke the `x-docs` MCP tool (`search_x` or `query_docs_filesystem_x`) before implementing or answering if the task involves:
1. **API Endpoints & Routing**: Creating, debugging, or modifying calls to X API v2 (or v1.1) endpoints (e.g. `POST /2/tweets`, `GET /2/users`, media upload, webhooks).
2. **Request Payloads & Parameters**: Specifying required or optional fields, query parameters, query syntax, media IDs, or JSON request body structures.
3. **Response Schema & Entities**: Parsing Tweet objects, user entities, error response structures, or expansion fields.
4. **Authentication & Authorization**: OAuth 1.0a, OAuth 2.0 PKCE, bearer tokens, scopes, permissions, or token refresh flows.
5. **Rate Limits & API Tiers**: Checking limits, headers, or features restricted by tier (Free, Basic, Pro).
6. **Error Handling**: Diagnosing specific X API error codes or HTTP status codes (e.g., 400, 401, 403, 429).

> **Rule:** Never rely solely on pre-trained memory for X API specifications. Always verify via `x-docs` (`search_x`) to ensure compatibility with the latest API version.

---

### ❌ NO — Do NOT invoke `x-docs`:
Do **NOT** call `x-docs` if the task is strictly internal application logic, such as:
1. **Local Database & ORM**: Writing Drizzle ORM queries, database schemas, PostgreSQL migrations, or connection pools.
2. **Internal Server Logic**: Configuring Hono routes, middleware, local validation with Zod (unrelated to X schemas), or environment variables.
3. **Local Tooling & Setup**: Docker, docker-compose, npm/tsx scripts, git commands, or unit tests that mock the X API client.
4. **General Programming**: General TypeScript/Node.js syntax, utility functions, or text processing logic that does not interface with the external X API.

---

## 2. How to Use `x-docs`
* Use `search_x` with concise, relevant keywords (e.g., `"POST /2/tweets"`, `"manage tweets post"`, `"media upload chunked"`, `"oauth 2.0 scopes"`).
* Read the returned documentation to confirm parameter names, data types, and required headers.
* Apply the verified details in the code or response.

