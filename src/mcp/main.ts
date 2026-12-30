import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createMcpServer } from "./server.js";

// Starts the MCP server over stdio: the client (our agent) runs this as a child process.
// Important: with stdio, stdout is the protocol channel, so logs must go to stderr (console.error).
const crmUrl = process.env.CRM_URL ?? `http://localhost:${process.env.CRM_PORT ?? 4000}`;
await createMcpServer(crmUrl).connect(new StdioServerTransport());
console.error(`CRM MCP server ready (CRM at ${crmUrl})`);
