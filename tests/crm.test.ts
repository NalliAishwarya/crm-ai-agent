import { describe, it, expect, beforeEach, afterEach } from "vitest";
import type { Server } from "node:http";
import { openDb } from "../src/crm/db.js";
import { createApp } from "../src/crm/app.js";

let server: Server;
let base: string;

async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, {
    method,
    headers: { "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as any };
}

const future = () => new Date(Date.now() + 3 * 86400_000).toISOString();

beforeEach(async () => {
  const app = createApp(openDb(":memory:"));
  await new Promise<void>((r) => {
    server = app.listen(0, () => r());
  });
  const addr = server.address();
  base = `http://localhost:${typeof addr === "object" && addr ? addr.port : 0}`;
});

afterEach(() => new Promise<void>((r) => server.close(() => r())));

describe("leads", () => {
  it("creates a lead and normalises the phone number", async () => {
    const r = await api("POST", "/leads", { name: "Priya Sharma", company: "Nexa Foods", phone: "98480 12345" });
    expect(r.status).toBe(201);
    expect(r.body.phone).toBe("+919848012345");
    expect(r.body.stage).toBe("New");
  });

  it("rejects an invalid phone with a clear message", async () => {
    const r = await api("POST", "/leads", { name: "Test", phone: "12345" });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe("VALIDATION_ERROR");
    expect(r.body.error.details[0].field).toBe("phone");
  });

  it("refuses a duplicate phone", async () => {
    await api("POST", "/leads", { name: "A One", phone: "9848012345" });
    const r = await api("POST", "/leads", { name: "B Two", phone: "+91 98480 12345" });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe("DUPLICATE_PHONE");
  });

  it("search returns every match, so the agent can ask which one", async () => {
    await api("POST", "/leads", { name: "Ravi Kumar", company: "Acme", phone: "9848012345" });
    await api("POST", "/leads", { name: "Ravi Teja", company: "Zen", phone: "9701234567" });
    const r = await api("GET", "/leads?query=ravi");
    expect(r.body.results).toHaveLength(2);
  });

  it("returns 404 for an unknown lead", async () => {
    const r = await api("GET", "/leads/999");
    expect(r.status).toBe(404);
  });
});

describe("stages", () => {
  beforeEach(async () => {
    await api("POST", "/leads", { name: "Ravi Kumar", phone: "9848012345" });
  });

  it("allows moving forward", async () => {
    const r = await api("PATCH", "/leads/1/stage", { stage: "Negotiation" });
    expect(r.status).toBe(200);
    expect(r.body.old_stage).toBe("New");
    expect(r.body.new_stage).toBe("Negotiation");
  });

  it("needs confirmation to close a deal", async () => {
    const r = await api("PATCH", "/leads/1/stage", { stage: "Lost" });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe("CONFIRMATION_REQUIRED");
    const ok = await api("PATCH", "/leads/1/stage", { stage: "Lost", confirm: true });
    expect(ok.body.new_stage).toBe("Lost");
  });

  it("needs confirmation to move backwards", async () => {
    await api("PATCH", "/leads/1/stage", { stage: "Negotiation" });
    const r = await api("PATCH", "/leads/1/stage", { stage: "Contacted" });
    expect(r.body.error.code).toBe("CONFIRMATION_REQUIRED");
  });
});

describe("calls and tasks", () => {
  beforeEach(async () => {
    await api("POST", "/leads", { name: "Ravi Kumar", phone: "9848012345" });
  });

  it("logs a call once, even if sent twice", async () => {
    const call = { duration_minutes: 10, outcome: "interested", notes: "Wants a demo" };
    const first = await api("POST", "/leads/1/calls", call);
    const second = await api("POST", "/leads/1/calls", call);
    expect(first.status).toBe(201);
    expect(second.body.duplicate).toBe(true);
    const summary = await api("GET", "/leads/1");
    expect(summary.body.recent_calls).toHaveLength(1);
  });

  it("rejects an unknown call outcome", async () => {
    const r = await api("POST", "/leads/1/calls", { duration_minutes: 5, outcome: "maybe" });
    expect(r.status).toBe(400);
  });

  it("rejects a duration on an unanswered call, and accepts 0", async () => {
    const bad = await api("POST", "/leads/1/calls", { duration_minutes: 5, outcome: "no answer" });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe("INVALID_DURATION");
    const good = await api("POST", "/leads/1/calls", { duration_minutes: 0, outcome: "no answer" });
    expect(good.status).toBe(201);
  });

  it("creates a follow-up task and shows it in the summary", async () => {
    const r = await api("POST", "/leads/1/tasks", { title: "Send pricing", due_at: future() });
    expect(r.status).toBe(201);
    const summary = await api("GET", "/leads/1");
    expect(summary.body.open_tasks[0].title).toBe("Send pricing");
  });

  it("rejects a task due in the past", async () => {
    const r = await api("POST", "/leads/1/tasks", { title: "Too late", due_at: "2020-01-01T10:00:00+05:30" });
    expect(r.status).toBe(400);
  });
});

describe("safety", () => {
  it("does not allow deletes", async () => {
    const r = await api("DELETE", "/leads/1");
    expect(r.status).toBe(405);
  });
});
