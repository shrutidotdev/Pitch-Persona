import OpenAI from "openai";
import type { ReasoningEffort } from "openai/resources/shared";

export interface Provider {
  name: string;
  model: string;
  client: OpenAI;
  reasoningEffort?: Exclude<ReasoningEffort, null>;
}

// Trimmed: a stray space after a model name in .env makes Gemini answer 404.
const env = (name: string) => process.env[name]?.trim();

// Order = priority: the first provider is tried first, the next is the fallback.
// Both speak the OpenAI chat API, so one client class covers both; only URL, key and model differ.
const configs = [
  {
    name: "gemini",
    baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/",
    apiKey: env("GEMINI_API_KEY"),
    // gemini-2.5-* is closed to new API users (404). 3.5-flash-lite is Google's suggested replacement and answers fast.
    model: env("GEMINI_MODEL") || "gemini-3.5-flash-lite",
    // Gemini 3+ cannot turn thinking off, so keep it "low". ("none" only works on 2.5 models.)
    reasoningEffort: env("GEMINI_REASONING_EFFORT") ?? "low",
  },
  {
    name: "groq",
    baseURL: "https://api.groq.com/openai/v1",
    apiKey: env("GROQ_API_KEY"),
    model: env("GROQ_MODEL") || "openai/gpt-oss-120b",
    // Set GROQ_REASONING_EFFORT= (empty) for models without reasoning, e.g. Llama.
    reasoningEffort: env("GROQ_REASONING_EFFORT") ?? "low",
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
