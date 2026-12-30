import type { Content } from "@google/genai";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Llm, ToolSpec } from "./llm.js";
import { buildSystemPrompt } from "./prompt.js";

export interface TurnResult {
  reply: string;
  // response is what the tool returned (or its error), so a UI can show it.
  toolCalls: { name: string; args: Record<string, unknown>; ok: boolean; response?: unknown }[];
  steps: number;
  usage: { inputTokens: number; outputTokens: number };
  ms: number;
}

// Stops runaway loops (e.g. the model calling tools over and over).
const MAX_STEPS = 8;

export class CrmAgent {
  private history: Content[] = [];
  private userMessages: string[] = [];
  private tools: ToolSpec[] = [];

  constructor(
    private mcp: Client,
    private llm: Llm,
    private systemPrompt: () => string = () => buildSystemPrompt(),
  ) {}

  // Ask the MCP server which tools exist. These are what the model can choose from.
  async init() {
    const { tools } = await this.mcp.listTools();
    this.tools = tools.map((t) => ({ name: t.name, description: t.description ?? "", inputSchema: t.inputSchema }));
    return this.tools.map((t) => t.name);
  }

  // One user message → possibly several model steps and tool calls → one final reply.
  async ask(userText: string): Promise<TurnResult> {
    const started = Date.now();
    const usage = { inputTokens: 0, outputTokens: 0 };
    const toolCalls: TurnResult["toolCalls"] = [];

    this.userMessages.push(userText);
    this.history.push({ role: "user", parts: [{ text: userText }] });

    // Saved in the audit log. Includes the previous message, so a short "yes" still shows what it was about.
    const requestText = this.userMessages.slice(-2).join(" | ");

    for (let step = 1; step <= MAX_STEPS; step++) {
      const reply = await this.llm.generate(this.history, this.tools, this.systemPrompt());
      usage.inputTokens += reply.usage.inputTokens;
      usage.outputTokens += reply.usage.outputTokens;
      this.history.push(reply.raw);

      // No tool calls means the model is done (or is asking the user a question).
      if (reply.toolCalls.length === 0) {
        return { reply: reply.text?.trim() || "(no reply)", toolCalls, steps: step, usage, ms: Date.now() - started };
      }

      // Run every tool the model asked for, through MCP, and collect the results.
      const parts = [];
      for (const call of reply.toolCalls) {
        const { ok, response } = await this.runTool(call.name, call.args, requestText);
        toolCalls.push({ name: call.name, args: call.args, ok, response });
        parts.push({ functionResponse: { id: call.id, name: call.name, response } });
      }
      // Send the results back to the model as the next message, then loop.
      this.history.push({ role: "user", parts });
    }

    return {
      reply: `I stopped after ${MAX_STEPS} steps without finishing. Please try again with a simpler request.`,
      toolCalls,
      steps: MAX_STEPS,
      usage,
      ms: Date.now() - started,
    };
  }

  private async runTool(name: string, args: Record<string, unknown>, requestText: string) {
    try {
      const r: any = await this.mcp.callTool({ name, arguments: args, _meta: { request_text: requestText } });
      const text: string = r.content?.[0]?.text ?? "";
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = { message: text }; // e.g. MCP input validation errors are plain text
      }
      return r.isError
        ? { ok: false, response: { error: parsed } }
        : { ok: true, response: { result: parsed } };
    } catch (e) {
      return { ok: false, response: { error: { message: String(e) } } };
    }
  }

  reset() {
    this.history = [];
    this.userMessages = [];
  }
}
