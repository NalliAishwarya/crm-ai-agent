import { describe, it, expect, beforeEach, afterEach } from "vitest";
import type { Server } from "node:http";
import type { Content } from "@google/genai";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { openDb } from "../src/crm/db.js";
import { createApp } from "../src/crm/app.js";
import { createMcpServer } from "../src/mcp/server.js";
import { CrmAgent } from "../src/agent/agent.js";
import type { Llm, LlmReply, ToolCall } from "../src/agent/llm.js";
import { buildSystemPrompt } from "../src/agent/prompt.js";

// A fake LLM that plays back scripted replies. Each script step can look at the
// history (e.g. the last tool result) to decide what to "say", like a real model would.
type Step = (history: Content[]) => { text?: string; calls?: ToolCall[] };
function fakeLlm(script: Step[]): Llm & { seen: Content[][] } {
  let i = 0;
  const seen: Content[][] = [];
  return {
    seen,
    async generate(history): Promise<LlmReply> {
      seen.push(structuredClone(history));
      const step = script[Math.min(i++, script.length - 1)](history);
      const calls = step.calls ?? [];
      return {
        text: step.text,
        toolCalls: calls,
        raw: {
          role: "model",
          parts: calls.length ? calls.map((c) => ({ functionCall: { name: c.name, args: c.args } })) : [{ text: step.text }],
        },
        usage: { inputTokens: 100, outputTokens: 10 },
      };
    },
  };
}

const lastToolResult = (h: Content[]) => (h[h.length - 1].parts![0] as any).functionResponse.response;

let crmServer: Server;
let crmUrl: string;
let mcp: Client;

beforeEach(async () => {
  const app = createApp(openDb(":memory:"));
  await new Promise<void>((r) => {
    crmServer = app.listen(0, () => r());
  });
  const addr = crmServer.address();
  crmUrl = `http://localhost:${typeof addr === "object" && addr ? addr.port : 0}`;
  const [c, s] = InMemoryTransport.createLinkedPair();
  await createMcpServer(crmUrl).connect(s);
  mcp = new Client({ name: "test", version: "0" });
  await mcp.connect(c);

  for (const lead of [
    { name: "Ravi Kumar", company: "Acme", phone: "9848012345" },
    { name: "Ravi Teja", company: "Zen", phone: "9701234567" },
    { name: "Priya Sharma", company: "Nexa Foods", phone: "9876543210" },
  ]) {
    await fetch(`${crmUrl}/leads`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(lead) });
  }
});

afterEach(async () => {
  await mcp.close();
  await new Promise<void>((r) => crmServer.close(() => r()));
});

describe("agent loop", () => {
  it("loads the tools from the MCP server", async () => {
    const agent = new CrmAgent(mcp, fakeLlm([() => ({ text: "hi" })]));
    expect(await agent.init()).toContain("log_call");
  });

  it("runs a multi-step request: find the lead, then log the call", async () => {
    const llm = fakeLlm([
      () => ({ calls: [{ name: "find_lead", args: { query: "Priya" } }] }),
      (h) => {
        const id = lastToolResult(h).result.leads[0].id;
        return { calls: [{ name: "log_call", args: { lead_id: id, duration_minutes: 10, outcome: "interested" } }] };
      },
      () => ({ text: "Logged a 10-minute call with Priya Sharma." }),
    ]);
    const agent = new CrmAgent(mcp, llm);
    await agent.init();
    const r = await agent.ask("Log a call with Priya, 10 mins, interested");

    expect(r.toolCalls.map((t) => t.name)).toEqual(["find_lead", "log_call"]);
    expect(r.toolCalls.every((t) => t.ok)).toBe(true);
    expect(r.steps).toBe(3);
    expect(r.usage.inputTokens).toBe(300);

    const lead = await (await fetch(`${crmUrl}/leads/3`)).json();
    expect(lead.recent_calls).toHaveLength(1);
  });

  it("passes both Ravis back to the model so it can ask which one", async () => {
    const llm = fakeLlm([
      () => ({ calls: [{ name: "find_lead", args: { query: "Ravi" } }] }),
      (h) => ({ text: `I found ${lastToolResult(h).result.count} leads named Ravi. Which one?` }),
    ]);
    const agent = new CrmAgent(mcp, llm);
    await agent.init();
    const r = await agent.ask("Log a call with Ravi");
    expect(r.reply).toContain("2 leads");
  });

  it("sends tool errors back to the model instead of crashing", async () => {
    const llm = fakeLlm([
      () => ({ calls: [{ name: "update_stage", args: { lead_id: 1, stage: "Won" } }] }),
      (h) => ({ text: `Error code: ${lastToolResult(h).error.error.code}` }),
    ]);
    const agent = new CrmAgent(mcp, llm);
    await agent.init();
    const r = await agent.ask("Mark Ravi Kumar as won");
    expect(r.toolCalls[0].ok).toBe(false);
    expect(r.reply).toContain("CONFIRMATION_REQUIRED");
  });

  it("keeps the conversation, so a follow-up 'yes' has context, and audits both messages", async () => {
    const llm = fakeLlm([
      () => ({ text: "Moving to Won needs confirmation. Shall I?" }),
      () => ({ calls: [{ name: "update_stage", args: { lead_id: 1, stage: "Won", confirm: true } }] }),
      () => ({ text: "Done: Ravi Kumar is now Won." }),
    ]);
    const agent = new CrmAgent(mcp, llm);
    await agent.init();
    await agent.ask("Mark Ravi Kumar as won");
    const r = await agent.ask("yes");

    expect(r.reply).toContain("Won");
    expect(llm.seen[1].length).toBe(3); // user, model, user: the first turn is still there
    const audit = await (await fetch(`${crmUrl}/audit`)).json();
    expect(audit.entries[0].request_text).toBe("Mark Ravi Kumar as won | yes");
  });

  it("stops after the step limit instead of looping forever", async () => {
    const llm = fakeLlm([() => ({ calls: [{ name: "find_lead", args: { query: "Ravi" } }] })]);
    const agent = new CrmAgent(mcp, llm);
    await agent.init();
    const r = await agent.ask("loop please");
    expect(r.steps).toBe(8);
    expect(r.reply).toContain("stopped");
  });
});

describe("system prompt", () => {
  it("includes today's date in India time so relative dates can be resolved", () => {
    const p = buildSystemPrompt(new Date("2026-12-11T06:30:00Z"));
    expect(p).toContain("Friday");
    expect(p).toContain("11 December 2026");
    expect(p).toContain("+05:30");
  });
});
