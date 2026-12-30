import type { DatabaseSync } from "node:sqlite";
import { STAGES, type Stage } from "./schemas.js";

// An error the API turns into a clean HTTP response.
export class CrmError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export interface Lead {
  id: number;
  name: string;
  company: string | null;
  phone: string;
  email: string | null;
  source: string | null;
  stage: Stage;
  created_at: string;
  updated_at: string;
}

const now = () => new Date().toISOString();

// Calls with the same lead, duration, outcome and notes within this window are treated as duplicates.
const DUPLICATE_CALL_WINDOW_MS = 2 * 60 * 1000;

// Nobody talked on these calls, so their duration must be 0.
const UNANSWERED_OUTCOMES = ["no answer", "wrong number"];

export function createRepo(db: DatabaseSync) {
  function getLead(id: number): Lead {
    const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(id) as Lead | undefined;
    if (!lead) throw new CrmError(404, "LEAD_NOT_FOUND", `No lead with id ${id}`);
    return lead;
  }

  return {
    getLead,

    writeAudit(entry: { tool: string; input: unknown; result: "success" | "error"; changed_fields?: unknown; request_text?: string }) {
      db.prepare(
        "INSERT INTO audit_log (tool, input, result, changed_fields, request_text, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      ).run(
        entry.tool,
        JSON.stringify(entry.input),
        entry.result,
        entry.changed_fields === undefined ? null : JSON.stringify(entry.changed_fields),
        entry.request_text ?? null,
        now(),
      );
    },

    listAudit(limit: number) {
      return db.prepare("SELECT * FROM audit_log ORDER BY id DESC LIMIT ?").all(limit);
    },

    createLead(input: { name: string; company?: string; phone: string; email?: string; source?: string }): Lead {
      const existing = db.prepare("SELECT * FROM leads WHERE phone = ?").get(input.phone) as Lead | undefined;
      if (existing) {
        throw new CrmError(409, "DUPLICATE_PHONE", `A lead with this phone already exists: ${existing.name}`, {
          existing_lead_id: existing.id,
        });
      }
      const t = now();
      const res = db
        .prepare(
          `INSERT INTO leads (name, company, phone, email, source, stage, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'New', ?, ?)`,
        )
        .run(input.name, input.company ?? null, input.phone, input.email ?? null, input.source ?? null, t, t);
      return getLead(Number(res.lastInsertRowid));
    },

    searchLeads(query: string): Lead[] {
      const digits = query.replace(/\D/g, "");
      const like = `%${query.toLowerCase()}%`;
      const params: string[] = [like, like];
      let phoneClause = "";
      if (digits.length >= 4) {
        phoneClause = " OR phone LIKE ?";
        params.push(`%${digits}%`);
      }
      return db
        .prepare(
          `SELECT * FROM leads
           WHERE lower(name) LIKE ? OR lower(company) LIKE ?${phoneClause}
           ORDER BY updated_at DESC LIMIT 10`,
        )
        .all(...params) as unknown as Lead[];
    },

    getLeadSummary(id: number) {
      const lead = getLead(id);
      const recent_calls = db
        .prepare("SELECT * FROM calls WHERE lead_id = ? ORDER BY called_at DESC LIMIT 5")
        .all(id);
      const open_tasks = db
        .prepare("SELECT * FROM tasks WHERE lead_id = ? AND status = 'open' ORDER BY due_at ASC")
        .all(id);
      return { ...lead, recent_calls, open_tasks };
    },

    updateStage(id: number, stage: Stage, confirm: boolean) {
      const lead = getLead(id);
      const from = STAGES.indexOf(lead.stage);
      const to = STAGES.indexOf(stage);

      if (lead.stage === stage) {
        return { lead, old_stage: lead.stage, new_stage: stage, changed: false };
      }
      if (lead.stage === "Won" || lead.stage === "Lost") {
        if (!confirm) {
          throw new CrmError(409, "CONFIRMATION_REQUIRED", `Lead is already ${lead.stage}. Reopening it needs confirmation.`);
        }
      }
      const isBackwards = to < from;
      const isClosing = stage === "Won" || stage === "Lost";
      if ((isBackwards || isClosing) && !confirm) {
        throw new CrmError(
          409,
          "CONFIRMATION_REQUIRED",
          `Moving from ${lead.stage} to ${stage} needs confirmation from the user.`,
        );
      }
      db.prepare("UPDATE leads SET stage = ?, updated_at = ? WHERE id = ?").run(stage, now(), id);
      return { lead: getLead(id), old_stage: lead.stage, new_stage: stage, changed: true };
    },

    logCall(id: number, input: { duration_minutes: number; outcome: string; notes?: string }) {
      getLead(id);
      // Guards against mixing up WHEN a call happened with HOW LONG it was ("tried 5 mins ago, no answer").
      if (UNANSWERED_OUTCOMES.includes(input.outcome) && input.duration_minutes > 0) {
        throw new CrmError(
          400,
          "INVALID_DURATION",
          `A "${input.outcome}" call has no conversation, so duration_minutes must be 0 (got ${input.duration_minutes}). ` +
            `If the user said something like "5 mins ago", that is when the call happened, not how long it lasted.`,
        );
      }
      const since = new Date(Date.now() - DUPLICATE_CALL_WINDOW_MS).toISOString();
      const dup = db
        .prepare(
          `SELECT * FROM calls WHERE lead_id = ? AND duration_minutes = ? AND outcome = ?
           AND coalesce(notes, '') = ? AND called_at >= ? LIMIT 1`,
        )
        .get(id, input.duration_minutes, input.outcome, input.notes ?? "", since);
      if (dup) return { call: dup, duplicate: true };

      const t = now();
      const res = db
        .prepare("INSERT INTO calls (lead_id, duration_minutes, outcome, notes, called_at) VALUES (?, ?, ?, ?, ?)")
        .run(id, input.duration_minutes, input.outcome, input.notes ?? null, t);
      db.prepare("UPDATE leads SET updated_at = ? WHERE id = ?").run(t, id);
      const call = db.prepare("SELECT * FROM calls WHERE id = ?").get(Number(res.lastInsertRowid));
      return { call, duplicate: false };
    },

    createTask(id: number, input: { title: string; due_at: string }) {
      getLead(id);
      const res = db
        .prepare("INSERT INTO tasks (lead_id, title, due_at, status, created_at) VALUES (?, ?, ?, 'open', ?)")
        .run(id, input.title, new Date(input.due_at).toISOString(), now());
      return db.prepare("SELECT * FROM tasks WHERE id = ?").get(Number(res.lastInsertRowid));
    },
  };
}

export type Repo = ReturnType<typeof createRepo>;
