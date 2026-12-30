import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

// A tiny MCP client that does by hand what the agent will do automatically in Milestone 3:
// start the MCP server, list its tools, then call a few of them.
// Run the CRM first (npm run crm), then: npm run mcp:demo

const transport = new StdioClientTransport({
  command: process.execPath, // the same node that runs this script
  args: ["--import", "tsx", "src/mcp/main.ts"],
  stderr: "inherit",
});
const client = new Client({ name: "demo-client", version: "0.1.0" });
await client.connect(transport);

const { tools } = await client.listTools();
console.log("\nTools offered by the MCP server:");
for (const t of tools) console.log(`  - ${t.name}: ${t.description?.slice(0, 80)}...`);

const show = async (name: string, args: Record<string, unknown>) => {
  const r: any = await client.callTool({ name, arguments: args, _meta: { request_text: "demo script" } });
  console.log(`\n> ${name} ${JSON.stringify(args)}${r.isError ? "  (error)" : ""}`);
  console.log(r.content[0].text);
};

await show("find_lead", { query: "ravi" });                        // two matches: agent must ask which one
await show("log_call", { lead_id: 1, duration_minutes: 10, outcome: "interested", notes: "Wants a demo" });
await show("update_stage", { lead_id: 1, stage: "Won" });          // needs confirmation
await show("log_call", { lead_id: 1, duration_minutes: 5, outcome: "maybe" }); // invalid outcome

await client.close();
