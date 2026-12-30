# CRM Assistant Agent

An AI assistant that updates a CRM from plain English. A Gemini-powered agent decides which actions to take and calls them through an MCP server, which validates every input and keeps an audit log.

> Status: **Milestones 1–3 of 6 done** (mock CRM API, MCP server, agent).

## Requirements

- Node.js 22.13 or newer (uses Node's built-in SQLite, so nothing native to compile)

## Run the mock CRM

```bash
npm install
npm run seed     # loads 5 sample leads (including two "Ravi"s)
npm run crm      # starts the API on http://localhost:4000
npm test         # runs all tests
```

## Chat with the agent

1. Copy `.env.example` to `.env` and add your `GEMINI_API_KEY` (from aistudio.google.com).
2. With the CRM running, in a second terminal:

```bash
npm run agent    # terminal chat; try "Log a call with Ravi, 10 mins, interested"
npm run models   # lists the Gemini models your key can use (set GEMINI_MODEL in .env)
```

Each reply shows the tools called (✓ / ✗), the number of steps, tokens used and time taken.

## Run the MCP server

With the CRM running, in a second terminal:

```bash
npm run mcp:demo   # starts the MCP server, lists its tools and calls a few
```

`npm run mcp` starts the server on its own (stdio), for an MCP client such as Claude Desktop.

### Tools

| Tool | What it does |
| --- | --- |
| `find_lead` | Search by name, company or phone; returns every match |
| `create_lead` | Add a new lead |
| `get_lead_summary` | Stage, last 5 calls, open tasks |
| `log_call` | Record a call (duplicates ignored) |
| `update_stage` | Move a deal; risky moves return `CONFIRMATION_REQUIRED` |
| `create_task` | Follow-up reminder with an exact date-time |

Every change is written to the audit log (`GET /audit` on the CRM), including failed attempts and the user's original request. CRM calls time out after 5 s and retry up to 3 times on network or server errors.

## API

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/leads` | Create a lead |
| GET | `/leads?query=` | Search by name, company or phone |
| GET | `/leads/:id` | Lead with recent calls and open tasks |
| PATCH | `/leads/:id/stage` | Change stage (`confirm: true` needed to go backwards or close) |
| POST | `/leads/:id/calls` | Log a call (duplicates within 2 minutes are ignored) |
| POST | `/leads/:id/tasks` | Create a follow-up task |
| GET / POST | `/audit` | Read / write the audit log |

Errors always come back as `{ "error": { "code", "message", "details" } }`. Deletes are not allowed.

## Project layout

```
src/crm/
  db.ts        SQLite tables
  schemas.ts   Zod validation (phone, stages, outcomes, dates)
  repo.ts      Business rules: stage moves, duplicate calls
  app.ts       Express routes and error handling
  server.ts    Starts the API
  seed.ts      Sample data
src/mcp/
  crmClient.ts HTTP client for the CRM: timeouts, retries
  tools.ts     The six MCP tools, their schemas and descriptions, audit logging
  server.ts    Builds the MCP server
  main.ts      Starts it over stdio
  demo.ts      Small MCP client that tries the tools
src/agent/
  llm.ts       Gemini client behind a small interface, with retries
  prompt.ts    System prompt: rules, current date and time
  agent.ts     The agent loop: model → tools via MCP → model, up to 8 steps
  cli.ts       Terminal chat
  models.ts    Lists available Gemini models
tests/
  agent.test.ts Agent loop tests with a scripted fake LLM
  crm.test.ts  API tests (in-memory database)
  mcp.test.ts  MCP tool tests with a real MCP client
```
