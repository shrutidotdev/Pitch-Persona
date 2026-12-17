import "server-only";
import { currentUser } from "@clerk/nextjs/server";
import { db } from "@/lib/db";
import type { ChatMessage } from "@/lib/chat";
import type { ScoreResponse } from "@/app/types/scorecard";

export interface StoredMessage extends ChatMessage {
  id: string;
  created_at: string;
}

function check<T>(res: { data: T; error: { message: string } | null }, what: string): T {
  // Cut long messages: an unreachable Supabase answers with a whole HTML error page.
  if (res.error) throw new Error(`${what}: ${res.error.message.slice(0, 300)}`);
  return res.data;
}

/** Like check, for queries that always return data when they succeed (.single(), lists). */
function must<T>(res: { data: T; error: { message: string } | null }, what: string): NonNullable<T> {
  const data = check(res, what);
  if (data == null) throw new Error(`${what}: no data returned`);
  return data;
}

/** The webhook normally creates the user row; this covers local dev (Clerk can't reach localhost) and missed webhooks. */
export async function ensureUser(userId: string) {
  const user = await currentUser();
  if (!user || user.id !== userId) throw new Error("Signed-in user not found");
  check(
    await db.from("users").upsert({
      id: user.id,
      email: user.primaryEmailAddress?.emailAddress ?? null,
      first_name: user.firstName,
      last_name: user.lastName,
      avatar_url: user.imageUrl,
      updated_at: new Date().toISOString(),
    }),
    "save user"
  );
}

/** Returns the session only if it belongs to this user, so nobody can read or write someone else's chat by guessing an id. */
export async function getOwnedSession(sessionId: string, userId: string) {
  return check(
    await db.from("sessions").select("id, persona_slug").eq("id", sessionId).eq("user_id", userId).maybeSingle(),
    "load session"
  ) as { id: string; persona_slug: string } | null;
}

export async function createSession(userId: string, personaSlug: string, title: string) {
  const row = must(
    await db.from("sessions").insert({ user_id: userId, persona_slug: personaSlug, title }).select("id").single(),
    "create session"
  );
  return row.id as string;
}

export async function getMessages(sessionId: string): Promise<StoredMessage[]> {
  return must(
    await db.from("messages").select("id, role, content, created_at").eq("session_id", sessionId).order("created_at"),
    "load messages"
  );
}

export async function addMessage(m: {
  id?: string;
  sessionId: string;
  userId: string;
  role: ChatMessage["role"];
  content: string;
  provider?: string;
  model?: string;
}) {
  const row = must(
    await db
      .from("messages")
      .insert({
        id: m.id,
        session_id: m.sessionId,
        user_id: m.userId,
        role: m.role,
        content: m.content,
        provider: m.provider,
        model: m.model,
      })
      .select("id")
      .single(),
    "save message"
  );
  check(await db.from("sessions").update({ updated_at: new Date().toISOString() }).eq("id", m.sessionId), "touch session");
  return row.id as string;
}

/** For "regenerate": drop everything after the given user message. Returns false if it isn't a user message in this session. */
export async function deleteMessagesAfter(sessionId: string, userMessageId: string) {
  const anchor = check(
    await db.from("messages").select("role, created_at").eq("id", userMessageId).eq("session_id", sessionId).maybeSingle(),
    "load message"
  );
  if (anchor?.role !== "user") return false;
  check(
    await db.from("messages").delete().eq("session_id", sessionId).gt("created_at", anchor.created_at),
    "delete messages"
  );
  return true;
}

export async function saveScorecard(sessionId: string, scores: ScoreResponse, provider: string, model: string) {
  check(await db.from("scorecards").insert({ session_id: sessionId, scores, provider, model }), "save scorecard");
}

export interface SessionSummary {
  id: string;
  title: string | null;
  updated_at: string;
  scorecards: { scores: ScoreResponse; created_at: string }[]; // oldest first
}

/** The user's conversations with this persona, newest first, each with its scorecards (for the sidebar and chart). */
export async function listSessions(userId: string, personaSlug: string): Promise<SessionSummary[]> {
  return must(
    await db
      .from("sessions")
      .select("id, title, updated_at, scorecards(scores, created_at)")
      .eq("user_id", userId)
      .eq("persona_slug", personaSlug)
      .order("updated_at", { ascending: false })
      .order("created_at", { referencedTable: "scorecards" })
      .limit(50),
    "list sessions"
  );
}

/** One conversation's messages and latest scorecard. Check ownership before calling. */
export async function loadSession(sessionId: string) {
  const [messages, card] = await Promise.all([
    getMessages(sessionId),
    db.from("scorecards").select("scores").eq("session_id", sessionId).order("created_at", { ascending: false }).limit(1).maybeSingle(),
  ]);
  return {
    sessionId,
    messages,
    scorecard: (check(card, "load scorecard")?.scores ?? null) as ScoreResponse | null,
  };
}
