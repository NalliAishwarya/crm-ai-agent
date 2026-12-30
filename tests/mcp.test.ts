import { describe, it, expect, beforeEach, afterEach } from "vitest";
import type { Server } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { openDb } from "../src/crm/db.js";
import { createApp } from "../src/crm/app.js";
import { createMcpServer } from "../src/mcp/server.js";
import { createCrmClient, CrmApiError } from "../src/mcp/crmClient.js";

let crmServer: Server;
let crmUrl: string;
let client: Client;

const parse = (r: any) => JSON.parse(r.content[0].text);
const call = (name: string, args: Record<string, unknown>, request_text?: string) =>
  client.callTool({ name, arguments: args, _meta: request_text ? { request_text } : undefined }) as Promise<any>;

beforeEach(async () => {
  const app = createApp(openDb(":memory:"));
  await new Promise<void>((r) => {
    crmServer = app.listen(0, () => r());
  });
  const addr = crmServer.address();
  crmUrl = `http://localhost:${typeof addr === "object" && addr ? addr.port : 0}`;

  // Connect a real MCP client to our MCP server, in memory (no child process needed in tests).
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createMcpServer(crmUrl).connect(serverSide);
  client = new Client({ name: "test", version: "0" });
  await client.connect(clientSide);

  await call("create_lead", { name: "Ravi Kumar", company: "Acme", phone: "9848012345" });
  await call("create_lead", { name: "Ravi Teja", company: "Zen", phone: "9701234567" });
});

afterEach(async () => {
  await client.close();
  await new Promise<void>((r) => crmServer.close(() => r()));
});

describe("MCP server", () => {
  it("offers exactly the six CRM tools, and no delete", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      ["create_lead", "create_task", "find_lead", "get_lead_summary", "log_call", "update_stage"],
    );
  });

  it("find_lead returns all matches with only the fields the AI needs", async () => {
    const r = parse(await call("find_lead", { query: "ravi" }));
    expect(r.count).toBe(2);
    expect(Object.keys(r.leads[0]).sort()).toEqual(["company", "id", "name", "phone", "stage"]);
  });

  it("logs a call and writes an audit entry with the user's sentence", async () => {
    const r = await call(
      "log_call",
      { lead_id: 1, duration_minutes: 10, outcome: "interested" },
      "Log a call with Ravi from Acme, 10 minutes, he's interested",
    );
    expect(r.isError).toBeFalsy();
    const audit = await (await fetch(`${crmUrl}/audit`)).json();
    const entry = audit.entries.find((e: any) => e.tool === "log_call");
    expect(entry.result).toBe("success");
    expect(entry.request_text).toContain("10 minutes");
  });

  it("rejects bad input before it reaches the CRM", async () => {
    const r = await call("log_call", { lead_id: 1, duration_minutes: 5, outcome: "maybe" });
    expect(r.isError).toBe(true);
  });

  it("returns CONFIRMATION_REQUIRED as a readable error, then works with confirm", async () => {
    const first = await call("update_stage", { lead_id: 1, stage: "Lost" });
    expect(first.isError).toBe(true);
    expect(parse(first).error.code).toBe("CONFIRMATION_REQUIRED");

    const second = parse(await call("update_stage", { lead_id: 1, stage: "Lost", confirm: true }));
    expect(second.new_stage).toBe("Lost");
  });

  it("logs failed attempts in the audit log too", async () => {
    await call("update_stage", { lead_id: 1, stage: "Won" });
    const audit = await (await fetch(`${crmUrl}/audit`)).json();
    expect(audit.entries[0].result).toBe("error");
  });

  it("reports an unknown lead clearly", async () => {
    const r = await call("get_lead_summary", { lead_id: 999 });
    expect(parse(r).error.code).toBe("LEAD_NOT_FOUND");
  });
});

describe("CRM client retries", () => {
  it("gives up with CRM_UNAVAILABLE when the CRM is down", async () => {
    const crm = createCrmClient("http://localhost:1", { retries: 3, timeoutMs: 500, backoffMs: 10 });
    await expect(crm.get("/leads?query=ravi")).rejects.toMatchObject({ code: "CRM_UNAVAILABLE" });
  });

  it("does not retry errors that can't succeed (like 404)", async () => {
    const crm = createCrmClient(crmUrl, { retries: 3, timeoutMs: 1000, backoffMs: 10 });
    const err: any = await crm.get("/leads/999").catch((e) => e);
    expect(err).toBeInstanceOf(CrmApiError);
    expect(err.status).toBe(404);
  });
});
