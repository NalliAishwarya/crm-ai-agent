import { GoogleGenAI, type Content, type FunctionDeclaration } from "@google/genai";

// The agent only depends on this small interface, not on Gemini directly.
// That keeps the loop testable (tests use a fake LLM) and makes swapping models easy.

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: unknown; // JSON Schema, straight from the MCP server
}

export interface ToolCall {
  id?: string;
  name: string;
  args: Record<string, unknown>;
}

export interface LlmReply {
  text?: string;
  toolCalls: ToolCall[];
  raw: Content; // the model's message, kept as-is so it can be sent back in the history
  usage: { inputTokens: number; outputTokens: number };
}

export interface Llm {
  generate(history: Content[], tools: ToolSpec[], systemPrompt: string): Promise<LlmReply>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// On a 429, Gemini says how long to wait ("Please retry in 12.9s"). Use that when it's there.
function retryDelayMs(e: any): number | undefined {
  const msg = String(e?.message ?? "");
  const m = msg.match(/retry in ([\d.]+)s/i) ?? msg.match(/"retryDelay":"([\d.]+)s"/);
  return m ? Math.ceil(Number(m[1]) * 1000) + 500 : undefined;
}

export function createGeminiLlm(apiKey: string, model: string): Llm {
  const ai = new GoogleGenAI({ apiKey });

  return {
    async generate(history, tools, systemPrompt) {
      const functionDeclarations: FunctionDeclaration[] = tools.map((t) => ({
        name: t.name,
        description: t.description,
        parametersJsonSchema: t.inputSchema,
      }));

      // Retry rate limits (429) and server errors (5xx): wait as long as Gemini asks, else 1s, 2s.
      for (let attempt = 1; ; attempt++) {
        try {
          const res = await ai.models.generateContent({
            model,
            contents: history,
            config: {
              systemInstruction: systemPrompt,
              tools: [{ functionDeclarations }],
              temperature: 0, // CRM updates should be predictable, not creative
            },
          });

          const raw: Content = res.candidates?.[0]?.content ?? { role: "model", parts: [{ text: "" }] };
          // Join the text parts ourselves (skipping hidden "thought" parts). Reading res.text
          // prints an SDK warning whenever the reply also contains tool calls.
          const text = (raw.parts ?? [])
            .filter((p) => typeof p.text === "string" && !p.thought)
            .map((p) => p.text)
            .join("");
          return {
            text,
            toolCalls: (res.functionCalls ?? []).map((fc) => ({
              id: fc.id,
              name: fc.name ?? "",
              args: (fc.args ?? {}) as Record<string, unknown>,
            })),
            raw: { role: "model", parts: raw.parts ?? [] },
            usage: {
              inputTokens: res.usageMetadata?.promptTokenCount ?? 0,
              outputTokens: (res.usageMetadata?.candidatesTokenCount ?? 0) + (res.usageMetadata?.thoughtsTokenCount ?? 0),
            },
          };
        } catch (e: any) {
          const status = e?.status ?? e?.code;
          const retryable = status === 429 || (typeof status === "number" && status >= 500);
          if (!retryable || attempt >= 3) throw e;
          const waitMs = Math.min(retryDelayMs(e) ?? 1000 * 2 ** (attempt - 1), 60_000);
          console.error(`[gemini] ${status}, waiting ${(waitMs / 1000).toFixed(0)}s then retrying (attempt ${attempt + 1} of 3)...`);
          await sleep(waitMs);
        }
      }
    },
  };
}
