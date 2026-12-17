import OpenAI from "openai";
import type { ReasoningEffort } from "openai/resources/shared";

export interface Provider {
  name: string;
  model: string;
  client: OpenAI;
  reasoningEffort?: Exclude<ReasoningEffort, null>;
}

// Order = priority: the first provider is tried first, the next is the fallback.
// Both speak the OpenAI chat API, so one client class covers both; only URL, key and model differ.
const configs = [
  {
    name: "gemini",
    baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/",
    apiKey: process.env.GEMINI_API_KEY,
    model: process.env.GEMINI_MODEL || "gemini-2.5-flash",
    // "none" turns thinking off (2.5 models only). Gemini 3+ cannot turn it off: use "low" there.
    reasoningEffort: process.env.GEMINI_REASONING_EFFORT ?? "none",
  },
  {
    name: "groq",
    baseURL: "https://api.groq.com/openai/v1",
    apiKey: process.env.GROQ_API_KEY,
    model: process.env.GROQ_MODEL || "openai/gpt-oss-120b",
    // Set GROQ_REASONING_EFFORT= (empty) for models without reasoning, e.g. Llama.
    reasoningEffort: process.env.GROQ_REASONING_EFFORT ?? "low",
  },
];

export const providers: Provider[] = configs
  .filter((c) => c.apiKey)
  .map((c) => ({
    name: c.name,
    model: c.model,
    reasoningEffort: (c.reasoningEffort || undefined) as Provider["reasoningEffort"],
    // No SDK retries: on a 429 we want the next provider now, not three slow retries of this one.
    client: new OpenAI({ baseURL: c.baseURL, apiKey: c.apiKey, maxRetries: 0, timeout: 20_000 }),
  }));
