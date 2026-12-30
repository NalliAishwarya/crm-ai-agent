import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CALL_OUTCOMES, STAGES } from "../crm/schemas.js";
import { CrmApiError, type CrmClient } from "./crmClient.js";

// The descriptions below are written for the AI: they are how Gemini decides
// which tool to use and what to pass. Clear descriptions = better tool choices.

const leadId = z.number().int().positive().describe("The lead's id. Get it from find_lead first; never guess it.");

export function registerCrmTools(server: McpServer, crm: CrmClient) {
  // Runs a tool, writes the audit entry and turns the result (or error) into an MCP response.
  async function run(
    tool: string,
    input: unknown,
    requestText: string | undefined,
    writes: boolean,
    fn: () => Promise<{ data: unknown; changed?: unknown }>,
  ) {
    try {
      const { data, changed } = await fn();
      if (writes) await audit(tool, input, "success", changed, requestText);
      return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
    } catch (e) {
      const error =
        e instanceof CrmApiError
          ? { code: e.code, message: e.message, details: e.details }
          : { code: "UNEXPECTED", message: String(e) };
      if (writes) await audit(tool, input, "error", { error }, requestText);
      // isError tells the agent the tool failed, and the message tells it why,
      // so it can fix the input or ask the user (e.g. CONFIRMATION_REQUIRED).
      return { isError: true, content: [{ type: "text" as const, text: JSON.stringify({ error }, null, 2) }] };
    }
  }

  async function audit(tool: string, input: unknown, result: "success" | "error", changed: unknown, requestText?: string) {
    try {
      await crm.post("/audit", { tool, input, result, changed_fields: changed, request_text: requestText });
    } catch (e) {
      // Never fail the user's action just because the audit write failed, but make it visible.
      console.error(`[audit] failed to write entry for ${tool}:`, e);
    }
  }

  // The agent can pass the user's original sentence in _meta.request_text, so the audit log shows why a change was made.
  const reqText = (extra: { _meta?: Record<string, unknown> }) =>
    typeof extra._meta?.request_text === "string" ? (extra._meta.request_text as string) : undefined;

  server.registerTool(
    "find_lead",
    {
      title: "Find lead",
      description:
        "Search leads by name, company or phone number. Returns every match. " +
        "If more than one lead matches, ask the user which one they mean before doing anything else.",
      inputSchema: { query: z.string().min(2).describe("Name, company or phone number to search for") },
      annotations: { readOnlyHint: true },
    },
    async ({ query }, extra) =>
      run("find_lead", { query }, reqText(extra), false, async () => {
        const { results } = await crm.get<{ results: any[] }>(`/leads?query=${encodeURIComponent(query)}`);
        // Return only what the AI needs: fewer tokens, less to get confused by.
        return {
          data: {
            count: results.length,
            leads: results.map((l) => ({ id: l.id, name: l.name, company: l.company, phone: l.phone, stage: l.stage })),
          },
        };
      }),
  );

  server.registerTool(
    "create_lead",
    {
      title: "Create lead",
      description: "Create a new lead. Use only when find_lead shows the person does not exist yet.",
      inputSchema: {
        name: z.string().min(2).describe("Full name"),
        phone: z.string().describe("Indian mobile number, e.g. 98480 12345 or +91 98480 12345"),
        company: z.string().optional(),
        email: z.string().email().optional(),
        source: z.string().optional().describe("Where the lead came from, e.g. Website, Referral"),
      },
      annotations: { destructiveHint: false },
    },
    async (input, extra) =>
      run("create_lead", input, reqText(extra), true, async () => {
        const lead = await crm.post<any>("/leads", input);
        return { data: lead, changed: { lead_id: lead.id, created: true } };
      }),
  );

  server.registerTool(
    "get_lead_summary",
    {
      title: "Get lead summary",
      description: "Get a lead's current stage, last 5 calls and open follow-up tasks.",
      inputSchema: { lead_id: leadId },
      annotations: { readOnlyHint: true },
    },
    async ({ lead_id }, extra) =>
      run("get_lead_summary", { lead_id }, reqText(extra), false, async () => ({
        data: await crm.get(`/leads/${lead_id}`),
      })),
  );

  server.registerTool(
    "log_call",
    {
      title: "Log call",
      description: "Record a phone call with a lead: how long it was, the outcome and any notes.",
      inputSchema: {
        lead_id: leadId,
        duration_minutes: z
          .number()
          .int()
          .min(0)
          .max(600)
          .describe(
            "How long the conversation lasted, in whole minutes. Use 0 if the call was not answered or was a wrong number. " +
              "'5 mins ago' is when the call happened, not how long it lasted.",
          ),
        outcome: z.enum(CALL_OUTCOMES).describe("What happened on the call"),
        notes: z.string().max(2000).optional().describe("Short summary in the user's words"),
      },
      annotations: { destructiveHint: false, idempotentHint: true },
    },
    async (input, extra) =>
      run("log_call", input, reqText(extra), true, async () => {
        const { call, duplicate } = await crm.post<{ call: any; duplicate: boolean }>(
          `/leads/${input.lead_id}/calls`,
          input,
        );
        return { data: { call, duplicate }, changed: { lead_id: input.lead_id, call_id: call.id, duplicate } };
      }),
  );

  server.registerTool(
    "update_stage",
    {
      title: "Update deal stage",
      description:
        `Move a lead to a new deal stage. Stages in order: ${STAGES.join(" → ")}. ` +
        "Moving backwards, or to Won or Lost, returns CONFIRMATION_REQUIRED: " +
        "then ask the user to confirm, and only if they say yes call again with confirm: true.",
      inputSchema: {
        lead_id: leadId,
        stage: z.enum(STAGES),
        confirm: z.boolean().optional().describe("Set to true only after the user has explicitly confirmed"),
      },
      annotations: { destructiveHint: false },
    },
    async (input, extra) =>
      run("update_stage", input, reqText(extra), true, async () => {
        const r = await crm.patch<any>(`/leads/${input.lead_id}/stage`, { stage: input.stage, confirm: input.confirm });
        return {
          data: { lead_id: input.lead_id, name: r.lead.name, old_stage: r.old_stage, new_stage: r.new_stage, changed: r.changed },
          changed: { stage: { from: r.old_stage, to: r.new_stage } },
        };
      }),
  );

  server.registerTool(
    "create_task",
    {
      title: "Create follow-up task",
      description:
        "Create a follow-up reminder for a lead. Convert relative times like 'Friday 4 pm' " +
        "into an exact ISO date-time with the user's time zone (Asia/Kolkata, +05:30).",
      inputSchema: {
        lead_id: leadId,
        title: z.string().min(3).max(200).describe("What to do, e.g. 'Follow up on pricing'"),
        due_at: z.string().describe("ISO 8601 date-time with offset, e.g. 2026-12-18T16:00:00+05:30"),
      },
      annotations: { destructiveHint: false },
    },
    async (input, extra) =>
      run("create_task", input, reqText(extra), true, async () => {
        const task = await crm.post<any>(`/leads/${input.lead_id}/tasks`, { title: input.title, due_at: input.due_at });
        return { data: task, changed: { lead_id: input.lead_id, task_id: task.id } };
      }),
  );
}
