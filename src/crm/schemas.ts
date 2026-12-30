import { z } from "zod";

// Deal stages in order. Moving forward is free; going backwards
// or closing a deal (Won/Lost) needs confirm: true.
export const STAGES = ["New", "Contacted", "Qualified", "Negotiation", "Won", "Lost"] as const;
export type Stage = (typeof STAGES)[number];

export const CALL_OUTCOMES = [
  "interested",
  "not interested",
  "call back later",
  "no answer",
  "wrong number",
] as const;

// Accepts "98480 12345", "+91 98480 12345", "09848012345" and stores "+919848012345".
export const phoneSchema = z
  .string()
  .transform((s) => s.replace(/[\s-]/g, ""))
  .transform((s) => s.replace(/^(\+91|91|0)(?=\d{10}$)/, ""))
  .refine((s) => /^[6-9]\d{9}$/.test(s), {
    message: "Phone must be a valid 10-digit Indian mobile number",
  })
  .transform((s) => `+91${s}`);

export const createLeadSchema = z.object({
  name: z.string().trim().min(2, "Name is too short").max(100),
  company: z.string().trim().max(100).optional(),
  phone: phoneSchema,
  email: z.string().trim().email("Email is not valid").optional(),
  source: z.string().trim().max(50).optional(),
});

export const searchLeadsSchema = z.object({
  query: z.string().trim().min(2, "Search needs at least 2 characters"),
});

export const updateStageSchema = z.object({
  stage: z.enum(STAGES),
  confirm: z.boolean().optional().default(false),
});

export const logCallSchema = z.object({
  duration_minutes: z.number().int().min(0).max(600),
  outcome: z.enum(CALL_OUTCOMES),
  notes: z.string().trim().max(2000).optional(),
});

export const createTaskSchema = z.object({
  title: z.string().trim().min(3).max(200),
  // ISO date-time with a time zone, e.g. 2026-12-18T16:00:00+05:30
  due_at: z
    .string()
    .datetime({ offset: true, message: "due_at must be an ISO date-time with time zone" })
    .refine((s) => new Date(s).getTime() > Date.now(), { message: "due_at must be in the future" }),
});

export const idParamSchema = z.coerce.number().int().positive();

export const auditEntrySchema = z.object({
  tool: z.string().min(1),
  input: z.unknown(),
  result: z.enum(["success", "error"]),
  changed_fields: z.unknown().optional(),
  request_text: z.string().max(2000).optional(),
});
