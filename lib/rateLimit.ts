import "server-only";
import { db } from "@/lib/db";

export type AiCallKind = "chat" | "followup" | "score";

// A sent message costs 2 calls (the reply + follow-up questions); Retry and Score cost 1 each.
const USER_CALLS_PER_HOUR = 60;
const USER_CALLS_PER_DAY = 200;
// Free tiers cap requests per day for the whole app, shared by every user. Stay under them with headroom.
const APP_CALLS_PER_DAY = Number(process.env.AI_DAILY_BUDGET) || 1500;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

async function countCalls(windowMs: number, userId?: string) {
  let query = db
    .from("ai_usage")
    .select("id", { count: "exact", head: true })
    .gte("created_at", new Date(Date.now() - windowMs).toISOString());
  if (userId) query = query.eq("user_id", userId);
  const { count, error } = await query;
  // A failed count request has no body, so supabase-js can return neither count nor error: fail closed.
  if (error || count === null) throw new Error(`usage count failed: ${error?.message.slice(0, 200) ?? "no count returned"}`);
  return count;
}

/**
 * Checks every AI quota from the database, so it holds across restarts and serverless instances.
 * Returns null when the call may go ahead, otherwise a message for the user.
 */
export async function checkQuota(userId: string): Promise<string | null> {
  const [userHour, userDay, appDay] = await Promise.all([
    countCalls(HOUR, userId),
    countCalls(DAY, userId),
    countCalls(DAY),
  ]);
  if (appDay >= APP_CALLS_PER_DAY) return "Pitch Persona has used today's free AI budget. Please come back tomorrow.";
  if (userDay >= USER_CALLS_PER_DAY) return "You've used your AI allowance for today. It frees up over the next 24 hours.";
  if (userHour >= USER_CALLS_PER_HOUR) return "You're going fast! Take a short break and try again in a few minutes.";
  return null;
}

/**
 * Logs one successful AI call. Never throws: losing a usage row must not lose the user's answer.
 * shortcut: check-then-record can overshoot by a few calls when one user fires requests in parallel;
 * move both into one Postgres function with a row lock if that ever matters.
 */
export async function recordUsage(userId: string, kind: AiCallKind, provider: string, model: string) {
  const { error } = await db.from("ai_usage").insert({ user_id: userId, kind, provider, model });
  if (error) console.error("[usage] could not record AI call:", error.message);
}
