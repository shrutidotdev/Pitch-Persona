import "server-only";
import type OpenAI from "openai";
import { z } from "zod";
import { providers, type Provider } from "./providers";

type Message = OpenAI.Chat.Completions.ChatCompletionMessageParam;

interface Options {
  messages: Message[];
  temperature?: number;
  /** Budget for the visible answer. */
  maxTokens: number;
}

export interface Answered {
  provider: string;
  model: string;
}

// Reasoning tokens count against max_tokens on both APIs; without headroom the answer gets cut off.
const THINKING_HEADROOM = 1024;

function requestParams(p: Provider, o: Options) {
  const thinks = p.reasoningEffort !== undefined && p.reasoningEffort !== "none";
  return {
    model: p.model,
    messages: o.messages,
    temperature: o.temperature,
    max_tokens: o.maxTokens + (thinks ? THINKING_HEADROOM : 0),
    ...(p.reasoningEffort && { reasoning_effort: p.reasoningEffort }),
  };
}

function describe(err: unknown): string {
  const status = (err as { status?: number })?.status;
  const message = err instanceof Error ? err.message : String(err);
  return status ? `${status} ${message}` : message;
}

function ensureProviders() {
  if (providers.length === 0) {
    throw new Error("No AI provider configured: set GEMINI_API_KEY and/or GROQ_API_KEY.");
  }
}

/**
 * Stream a chat answer from the first provider that works.
 * We wait for the first chunk before committing: some failures (quota, safety) only show up there,
 * and once text has reached the user we can no longer switch to another provider.
 */
export async function streamText(o: Options): Promise<Answered & { stream: AsyncIterable<string> }> {
  ensureProviders();
  let lastError: unknown;

  for (const p of providers) {
    try {
      const completion = await p.client.chat.completions.create({ ...requestParams(p, o), stream: true });
      const chunks = completion[Symbol.asyncIterator]();
      const first = await chunks.next();
      if (first.done) throw new Error("empty stream");

      console.info(`[ai] stream answered by ${p.name} (${p.model})`);
      async function* text() {
        for (let r = first; !r.done; r = await chunks.next()) {
          const t = r.value.choices[0]?.delta?.content;
          if (t) yield t;
        }
      }
      return { stream: text(), provider: p.name, model: p.model };
    } catch (err) {
      lastError = err;
      console.warn(`[ai] ${p.name} failed, trying next provider: ${describe(err)}`);
    }
  }
  throw lastError;
}

function parseJSON(text: string): unknown {
  try {
    // Some models wrap JSON in ```json fences even in JSON mode.
    return JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch {
    return undefined;
  }
}

/**
 * Ask for JSON and validate it against `schema`.
 * Broken or invalid JSON → one retry on the same provider, then the next provider.
 * API errors (429, 5xx, timeout, bad key) → straight to the next provider.
 */
export async function generateJSON<T>(o: Options, schema: z.ZodType<T>): Promise<Answered & { data: T }> {
  ensureProviders();
  let lastError: unknown;

  for (const p of providers) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      let text: string;
      try {
        const res = await p.client.chat.completions.create({
          ...requestParams(p, o),
          response_format: { type: "json_object" },
        });
        text = res.choices[0]?.message?.content ?? "";
      } catch (err) {
        lastError = err;
        console.warn(`[ai] ${p.name} failed, trying next provider: ${describe(err)}`);
        break;
      }

      const parsed = schema.safeParse(parseJSON(text));
      if (parsed.success) {
        console.info(`[ai] JSON answered by ${p.name} (${p.model}), attempt ${attempt}`);
        return { data: parsed.data, provider: p.name, model: p.model };
      }
      lastError = new Error(`invalid AI output from ${p.name}: ${z.prettifyError(parsed.error)}`);
      console.warn(`[ai] ${p.name} attempt ${attempt} returned invalid JSON:\n${z.prettifyError(parsed.error)}`);
    }
  }
  throw lastError;
}
