import "dotenv/config";
import { mkdirSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { openDb } from "../crm/db.js";
import { createApp } from "../crm/app.js";
import { createRepo } from "../crm/repo.js";
import { seedSampleData } from "../crm/sampleData.js";
import { createMcpServer } from "../mcp/server.js";
import { CrmAgent } from "../agent/agent.js";
import { createGeminiLlm, type Llm } from "../agent/llm.js";
import { cases, type EvalCase, type EvalContext } from "./cases.js";

// Evals: run every case against the REAL model and score how many pass.
//
//   npm run eval                       all cases, once
//   npm run eval -- --runs 3           each case 3 times (models aren't 100% consistent)
//   npm run eval -- --only data-01,ask-02
//
// Each case gets its own fresh in-memory CRM, so you don't need `npm run crm` running,
// and one case can't affect another.

const apiKey = process.env.GEMINI_API_KEY;
if (!apiKey) {
  console.error("GEMINI_API_KEY is missing. Copy .env.example to .env and add your key.");
  process.exit(1);
}
const model = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";

// ---------- command-line options ----------
const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
};
const runs = Math.max(1, Number(arg("runs") ?? 1) || 1);
const only = arg("only")?.split(",").map((s) => s.trim());
const selected = only ? cases.filter((c) => only.includes(c.id)) : cases;
// Gap between Gemini requests. The free tier allows 15 requests a minute (one every 4s),
// so the default is 4.5s. On a paid key, set EVAL_GAP_MS=0 to run at full speed.
const gapMs = Number(process.env.EVAL_GAP_MS ?? 4500);

if (selected.length === 0) {
  console.error(`No cases match --only ${only?.join(",")}. Ids: ${cases.map((c) => c.id).join(", ")}`);
  process.exit(1);
}

// ---------- helpers ----------
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function throttle(llm: Llm, ms: number): Llm {
  let last = 0;
  return {
    async generate(...args) {
      const wait = last + ms - Date.now();
      if (wait > 0) await sleep(wait);
      last = Date.now();
      return llm.generate(...args);
    },
  };
}

interface Result {
  id: string;
  category: EvalCase["category"];
  run: number;
  status: "PASS" | "FAIL" | "ERROR";
  reason?: string;
  messages: string[];
  replies: string[];
  toolCalls: EvalContext["toolCalls"];
  steps: number;
  inputTokens: number;
  outputTokens: number;
  ms: number;
}

// Fresh CRM + MCP server + agent for one case, the same wiring as the real app.
async function runCase(c: EvalCase, run: number, llm: Llm): Promise<Result> {
  const db = openDb(":memory:");
  seedSampleData(createRepo(db));
  const server: Server = await new Promise((r) => {
    const s = createApp(db).listen(0, () => r(s));
  });
  const port = (server.address() as { port: number }).port;

  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createMcpServer(`http://localhost:${port}`).connect(serverSide);
  const mcp = new Client({ name: "crm-eval", version: "0.1.0" });
  await mcp.connect(clientSide);

  const ctx: EvalContext = { db, replies: [], toolCalls: [], now: new Date() };
  const result: Result = {
    id: c.id, category: c.category, run, status: "PASS", messages: c.messages,
    replies: ctx.replies, toolCalls: ctx.toolCalls, steps: 0, inputTokens: 0, outputTokens: 0, ms: 0,
  };

  try {
    const agent = new CrmAgent(mcp, llm);
    await agent.init();
    for (const message of c.messages) {
      const r = await agent.ask(message);
      ctx.replies.push(r.reply);
      ctx.toolCalls.push(...r.toolCalls);
      result.steps += r.steps;
      result.inputTokens += r.usage.inputTokens;
      result.outputTokens += r.usage.outputTokens;
      result.ms += r.ms;
    }
    const reason = c.check(ctx);
    if (reason) Object.assign(result, { status: "FAIL", reason });
  } catch (e: any) {
    // Not the agent's fault (e.g. Gemini rate limit or network): counted separately from FAIL.
    Object.assign(result, { status: "ERROR", reason: e?.message ?? String(e) });
  } finally {
    await mcp.close();
    await new Promise((r) => server.close(r));
    db.close();
  }
  return result;
}

// ---------- run ----------
const llm = throttle(createGeminiLlm(apiKey, model), gapMs);
console.log(`\nEval · model: ${model} · ${selected.length} cases × ${runs} run(s)\n`);

const results: Result[] = [];
for (let run = 1; run <= runs; run++) {
  if (runs > 1) console.log(`── run ${run} of ${runs}`);
  for (const c of selected) {
    const r = await runCase(c, run, llm);
    results.push(r);
    const icon = r.status === "PASS" ? "✓" : r.status === "FAIL" ? "✗" : "!";
    console.log(`${icon} ${r.status.padEnd(5)} ${c.id.padEnd(10)} ${c.expect}  (${r.steps} steps, ${(r.ms / 1000).toFixed(1)}s)`);
    if (r.status !== "PASS") {
      console.log(`    why:   ${r.reason}`);
      for (const t of r.toolCalls) console.log(`    tool:  ${t.ok ? "✓" : "✗"} ${t.name} ${JSON.stringify(t.args)}`);
      console.log(`    reply: ${(r.replies.at(-1) ?? "").replace(/\s+/g, " ").slice(0, 200)}`);
    }
  }
}

// ---------- summary ----------
const count = (rs: Result[], s: Result["status"]) => rs.filter((r) => r.status === s).length;
const scored = results.filter((r) => r.status !== "ERROR"); // errors aren't the agent's fault, so not scored
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);
const passed = count(results, "PASS");

console.log(`\n── Score: ${passed} / ${scored.length} passed (${pct(passed, scored.length)}%)`);
for (const cat of [...new Set(selected.map((c) => c.category))]) {
  const rs = scored.filter((r) => r.category === cat);
  console.log(`   ${cat.padEnd(13)} ${count(rs, "PASS")} / ${rs.length}`);
}
if (runs > 1) {
  const flaky = selected.filter((c) => {
    const s = new Set(scored.filter((r) => r.id === c.id).map((r) => r.status));
    return s.size > 1;
  });
  if (flaky.length) console.log(`   flaky (passed some runs, failed others): ${flaky.map((c) => c.id).join(", ")}`);
}
const errors = count(results, "ERROR");
if (errors) console.log(`   ${errors} error(s), not scored. If they are rate limits (429), try EVAL_GAP_MS=6000.`);

const totalIn = results.reduce((a, r) => a + r.inputTokens, 0);
const totalOut = results.reduce((a, r) => a + r.outputTokens, 0);
const avgMs = results.reduce((a, r) => a + r.ms, 0) / Math.max(1, results.length);
console.log(`   tokens: ${totalIn} in / ${totalOut} out · avg ${(avgMs / 1000).toFixed(1)}s per case`);

// Full details (every reply and tool call) saved for later comparison.
mkdirSync("data", { recursive: true });
const file = "data/eval-results.json";
writeFileSync(file, JSON.stringify({ model, ranAt: new Date().toISOString(), runs, passed, scored: scored.length, results }, null, 2));
console.log(`   details: ${file}\n`);
