import "dotenv/config";
import express from "express";
import { fileURLToPath } from "node:url";
import { createGeminiLlm } from "../agent/llm.js";
import { createSessionStore } from "./sessions.js";

// The chat UI: serves the web page and a small JSON API for it.
//   npm run web   →   http://localhost:3000
// Everything runs in this one process (CRM, MCP server, agent), so `npm run crm` isn't needed.

const apiKey = process.env.GEMINI_API_KEY;
if (!apiKey) {
  console.error("GEMINI_API_KEY is missing. Copy .env.example to .env and add your key.");
  process.exit(1);
}
const model = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
const port = Number(process.env.PORT ?? process.env.WEB_PORT ?? 3000); // hosts like Render set PORT

// Limits that protect your Gemini quota once the demo is public.
const MAX_MESSAGES_PER_SESSION = 30;
const MAX_MESSAGE_LENGTH = 500;

const sessions = createSessionStore(createGeminiLlm(apiKey, model));
const app = express();
app.use(express.json({ limit: "10kb" }));
app.use(express.static(fileURLToPath(new URL("./public", import.meta.url))));

// Start a new sandbox (fresh CRM with the sample leads, empty conversation).
app.post("/api/session", async (req, res) => {
  const old = req.body?.sessionId;
  if (typeof old === "string") await sessions.remove(old); // "Reset demo" sends the old id
  const s = await sessions.create();
  res.json({ sessionId: s.id, model, limit: MAX_MESSAGES_PER_SESSION });
});

// Send one message to the agent. Returns its reply plus everything it did.
app.post("/api/chat", async (req, res) => {
  const s = sessions.get(req.body?.sessionId);
  if (!s) return void res.status(404).json({ error: "Your demo session expired. Press Reset to start a new one." });

  const message = typeof req.body?.message === "string" ? req.body.message.trim() : "";
  if (!message) return void res.status(400).json({ error: "Type a message first." });
  if (message.length > MAX_MESSAGE_LENGTH) {
    return void res.status(400).json({ error: `Please keep messages under ${MAX_MESSAGE_LENGTH} characters.` });
  }
  if (s.messages >= MAX_MESSAGES_PER_SESSION) {
    return void res.status(429).json({ error: `This demo allows ${MAX_MESSAGES_PER_SESSION} messages per session. Press Reset to start again.` });
  }
  if (s.busy) return void res.status(409).json({ error: "Still working on your last message." });

  s.busy = true;
  s.messages++;
  try {
    const turn = await s.agent.ask(message);
    res.json({ ...turn, messagesLeft: MAX_MESSAGES_PER_SESSION - s.messages });
  } catch (e: any) {
    const status = e?.status ?? e?.code;
    console.error("[web] agent error:", status, e?.message?.slice?.(0, 200));
    s.messages--; // a failed request doesn't count against the visitor
    const error =
      status === 429
        ? "The demo is busy right now (the free Gemini plan allows 15 requests a minute). Please try again in a minute."
        : "Something went wrong talking to Gemini. Please try again.";
    res.status(503).json({ error });
  } finally {
    s.busy = false;
  }
});

// The visitor's CRM data, for the "Leads" table on the page.
app.get("/api/leads", (req, res) => {
  const s = sessions.get(req.query.sessionId);
  if (!s) return void res.status(404).json({ error: "Session expired" });
  const leads = s.db
    .prepare(
      `SELECT l.id, l.name, l.company, l.stage,
         (SELECT count(*) FROM calls c WHERE c.lead_id = l.id) AS calls,
         (SELECT count(*) FROM tasks t WHERE t.lead_id = l.id AND t.status = 'open') AS open_tasks
       FROM leads l ORDER BY l.id`,
    )
    .all();
  const calls = s.db
    .prepare(
      `SELECT c.id, l.name, c.duration_minutes, c.outcome, c.notes, c.called_at
       FROM calls c JOIN leads l ON l.id = c.lead_id ORDER BY c.id DESC LIMIT 8`,
    )
    .all();
  const tasks = s.db
    .prepare(
      `SELECT t.id, l.name, t.title, t.due_at FROM tasks t JOIN leads l ON l.id = t.lead_id
       WHERE t.status = 'open' ORDER BY t.due_at`,
    )
    .all();
  res.json({ leads, calls, tasks });
});

app.get("/health", (_req, res) => {
  res.json({ ok: true, sessions: sessions.size() });
});

app.listen(port, () => {
  console.log(`\nCRM agent UI ready · model: ${model} · http://localhost:${port}\n`);
});
