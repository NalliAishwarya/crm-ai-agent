import express, { type NextFunction, type Request, type Response } from "express";
import { ZodError } from "zod";
import type { DatabaseSync } from "node:sqlite";
import { createRepo, CrmError } from "./repo.js";
import {
  auditEntrySchema,
  createLeadSchema,
  createTaskSchema,
  idParamSchema,
  logCallSchema,
  searchLeadsSchema,
  updateStageSchema,
} from "./schemas.js";

// Builds the Express app. Kept separate from server.ts so tests can use an in-memory database.
export function createApp(db: DatabaseSync) {
  const repo = createRepo(db);
  const app = express();
  app.use(express.json());

  const id = (req: Request) => idParamSchema.parse(req.params.id);

  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.post("/leads", (req, res) => {
    const lead = repo.createLead(createLeadSchema.parse(req.body));
    res.status(201).json(lead);
  });

  app.get("/leads", (req, res) => {
    const { query } = searchLeadsSchema.parse(req.query);
    res.json({ results: repo.searchLeads(query) });
  });

  app.get("/leads/:id", (req, res) => {
    res.json(repo.getLeadSummary(id(req)));
  });

  app.patch("/leads/:id/stage", (req, res) => {
    const { stage, confirm } = updateStageSchema.parse(req.body);
    res.json(repo.updateStage(id(req), stage, confirm));
  });

  app.post("/leads/:id/calls", (req, res) => {
    const result = repo.logCall(id(req), logCallSchema.parse(req.body));
    res.status(result.duplicate ? 200 : 201).json(result);
  });

  app.post("/leads/:id/tasks", (req, res) => {
    res.status(201).json(repo.createTask(id(req), createTaskSchema.parse(req.body)));
  });

  // Audit log: the MCP server writes here, the sales manager reads it.
  app.post("/audit", (req, res) => {
    repo.writeAudit(auditEntrySchema.parse(req.body) as Parameters<typeof repo.writeAudit>[0]);
    res.status(201).json({ ok: true });
  });

  app.get("/audit", (req, res) => {
    const limit = Math.min(Number(req.query.limit ?? 50) || 50, 200);
    res.json({ entries: repo.listAudit(limit) });
  });

  // Deletes are deliberately not supported.
  app.delete("/{*path}", (_req, res) => {
    res.status(405).json({ error: { code: "NOT_ALLOWED", message: "Deleting is not allowed in this CRM" } });
  });

  app.use((_req, res) => {
    res.status(404).json({ error: { code: "NOT_FOUND", message: "Route not found" } });
  });

  // One place that turns every error into the same JSON shape.
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) {
      res.status(400).json({
        error: {
          code: "VALIDATION_ERROR",
          message: "Some fields are invalid",
          details: err.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
        },
      });
      return;
    }
    if (err instanceof CrmError) {
      res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
      return;
    }
    if (err instanceof SyntaxError) {
      res.status(400).json({ error: { code: "BAD_JSON", message: "Request body is not valid JSON" } });
      return;
    }
    console.error(err);
    res.status(500).json({ error: { code: "INTERNAL", message: "Something went wrong" } });
  });

  return app;
}
