import "dotenv/config";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createGeminiLlm } from "./llm.js";
import { CrmAgent } from "./agent.js";

// Terminal chat with the CRM agent. Run the CRM first (npm run crm), then: npm run agent

const apiKey = process.env.GEMINI_API_KEY;
if (!apiKey) {
  console.error("GEMINI_API_KEY is missing. Copy .env.example to .env and add your key.");
  process.exit(1);
}
const model = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";

// Start our MCP server as a child process and connect to it.
const mcp = new Client({ name: "crm-agent", version: "0.1.0" });
await mcp.connect(
  new StdioClientTransport({
    command: process.execPath,
    args: ["--import", "tsx", "src/mcp/main.ts"],
    env: { ...process.env } as Record<string, string>,
    stderr: "ignore",
  }),
);

const agent = new CrmAgent(mcp, createGeminiLlm(apiKey, model));
const tools = await agent.init();

console.log(`\nCRM agent ready · model: ${model} · tools: ${tools.join(", ")}`);
console.log(`Type a request, "reset" to start over, or "exit" to quit.\n`);

const rl = createInterface({ input, output });
while (true) {
  const text = (await rl.question("you> ")).trim();
  if (!text) continue;
  if (text === "exit") break;
  if (text === "reset") {
    agent.reset();
    console.log("(conversation cleared)\n");
    continue;
  }

  try {
    const r = await agent.ask(text);
    for (const t of r.toolCalls) console.log(`  ${t.ok ? "✓" : "✗"} ${t.name} ${JSON.stringify(t.args)}`);
    console.log(`agent> ${r.reply}`);
    // Cost and latency for every request, as planned in the requirements.
    console.log(`  [${r.steps} steps · ${r.usage.inputTokens} in / ${r.usage.outputTokens} out tokens · ${(r.ms / 1000).toFixed(1)}s]\n`);
  } catch (e: any) {
    console.log(`agent> Sorry, something went wrong talking to Gemini: ${e?.message ?? e}\n`);
  }
}

rl.close();
await mcp.close();
