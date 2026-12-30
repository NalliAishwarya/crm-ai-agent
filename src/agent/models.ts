import "dotenv/config";
import { GoogleGenAI } from "@google/genai";

// Lists the Gemini models your API key can use for chat, so you can pick one for GEMINI_MODEL in .env.
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
const pager = await ai.models.list();
const names: string[] = [];
for await (const m of pager) {
  if (m.supportedActions?.includes("generateContent") && m.name?.includes("gemini")) {
    names.push(m.name.replace("models/", ""));
  }
}
console.log(names.sort().join("\n"));
