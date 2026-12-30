import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { openDb } from "../crm/db.js";
import { createApp } from "../crm/app.js";
import { createRepo } from "../crm/repo.js";
import { seedSampleData } from "../crm/sampleData.js";
import { createMcpServer } from "../mcp/server.js";
import { CrmAgent } from "../agent/agent.js";
import type { Llm } from "../agent/llm.js";

// Every visitor gets a private sandbox: their own in-memory CRM (with the sample leads),
// their own MCP connection and their own agent (which holds the conversation history).
// So two people trying the demo never see each other's changes.

export interface Session {
  id: string;
  db: DatabaseSync;
  agent: CrmAgent;
  messages: number; // how many messages this visitor has sent
  busy: boolean; // true while the agent is working on a message
  lastUsed: number;
  close: () => Promise<void>;
}

const IDLE_MS = 30 * 60 * 1000; // sandboxes are thrown away after 30 minutes without use
const MAX_SESSIONS = 50; // limits memory use on a small server

export function createSessionStore(llm: Llm) {
  const sessions = new Map<string, Session>();

  async function create(): Promise<Session> {
    if (sessions.size >= MAX_SESSIONS) {
      // Make room by closing the least recently used sandbox.
      const oldest = [...sessions.values()].sort((a, b) => a.lastUsed - b.lastUsed)[0];
      await remove(oldest.id);
    }

    const db = openDb(":memory:");
    seedSampleData(createRepo(db));

    // The CRM API listens on a random port on 127.0.0.1 only, so it can't be reached from outside.
    const crm: Server = await new Promise((resolve) => {
      const s = createApp(db).listen(0, "127.0.0.1", () => resolve(s));
    });
    const port = (crm.address() as { port: number }).port;

    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await createMcpServer(`http://127.0.0.1:${port}`).connect(serverSide);
    const mcp = new Client({ name: "crm-web", version: "0.1.0" });
    await mcp.connect(clientSide);

    const agent = new CrmAgent(mcp, llm);
    await agent.init();

    const session: Session = {
      id: randomUUID(),
      db,
      agent,
      messages: 0,
      busy: false,
      lastUsed: Date.now(),
      close: async () => {
        await mcp.close();
        await new Promise((r) => crm.close(r));
        db.close();
      },
    };
    sessions.set(session.id, session);
    return session;
  }

  function get(id: unknown): Session | undefined {
    const s = typeof id === "string" ? sessions.get(id) : undefined;
    if (s) s.lastUsed = Date.now();
    return s;
  }

  async function remove(id: string) {
    const s = sessions.get(id);
    if (!s) return;
    sessions.delete(id);
    await s.close().catch(() => {});
  }

  // Clean up idle sandboxes every 5 minutes.
  const timer = setInterval(() => {
    const cutoff = Date.now() - IDLE_MS;
    for (const s of sessions.values()) if (!s.busy && s.lastUsed < cutoff) void remove(s.id);
  }, 5 * 60 * 1000);
  timer.unref();

  return { create, get, remove, size: () => sessions.size };
}
