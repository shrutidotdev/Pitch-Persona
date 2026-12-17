import "server-only";
import { db } from "@/lib/db";

const MESSAGES_PER_HOUR = 30;

/**
 * Counts the user's own messages in the last rolling hour, straight from the messages table.
 * Unlike an in-memory counter this survives restarts and is shared by every serverless instance.
 * shortcut: "regenerate" adds no user message, so it isn't counted; add a counter if it gets abused.
 */
export async function checkRateLimit(userId: string) {
  const since = new Date(Date.now() - 3_600_000).toISOString();
  const { count, error } = await db
    .from("messages")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("role", "user")
    .gte("created_at", since);
  if (error) throw new Error(`rate limit check: ${error.message}`);

  const used = count ?? 0;
  return { allowed: used < MESSAGES_PER_HOUR, remaining: Math.max(0, MESSAGES_PER_HOUR - used) };
}
