import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createCrmClient } from "./crmClient.js";
import { registerCrmTools } from "./tools.js";

export function createMcpServer(crmUrl: string) {
  const server = new McpServer({ name: "crm-mcp-server", version: "0.1.0" });
  registerCrmTools(server, createCrmClient(crmUrl));
  return server;
}
