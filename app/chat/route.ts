import { NextRequest } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { z } from "zod";
import { streamText } from "@/lib/ai/generate";
import { MAX_MESSAGE_CHARS, trimMessages } from "@/lib/chat";
import { getPersonaBySlug } from "@/lib/personas";
import { checkQuota, recordUsage } from "@/lib/rateLimit";
import {
  addMessage,
  createSession,
  deleteMessagesAfter,
  ensureUser,
  getMessages,
  getOwnedSession,
} from "@/lib/sessions";

// The browser sends only the new message (or which message to regenerate), never the history:
// the server loads history from the database, so a user can't rewrite what the AI "said" earlier.
const Body = z.union([
  z.object({
    persona: z.string(),
    sessionId: z.uuid().nullish(),
    content: z.string().trim().min(1).max(MAX_MESSAGE_CHARS),
  }),
  z.object({
    persona: z.string(),
    sessionId: z.uuid(),
    regenerateFrom: z.uuid(),
  }),
]);

// The UI is a messaging app; without this some models (gpt-oss especially) answer with headings and **markdown**.
const CHAT_STYLE = `You are texting the user in a chat app. Write like a message, not a document:
- Keep it short: 2-5 short paragraphs, or a short list when you are giving steps.
- Plain text only. No headings, tables or markdown symbols, except **bold** for one or two key words.
- End with one question that moves their pitch forward.`;

export async function POST(req: NextRequest) {
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Sign in to chat" }, { status: 401 });

  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Invalid request" }, { status: 400 });
  const body = parsed.data;

  const persona = getPersonaBySlug(body.persona);
  if (!persona) return Response.json({ error: "Invalid persona" }, { status: 400 });

  let sessionId: string;
  let userMessageId: string | undefined;
  let history: { role: "user" | "assistant"; content: string }[];
  try {
    if (body.sessionId) {
      const session = await getOwnedSession(body.sessionId, userId);
      if (!session || session.persona_slug !== persona.slug) {
        return Response.json({ error: "Conversation not found" }, { status: 404 });
      }
    }

    // Before writing anything: new messages and regenerations both cost an AI call.
    const overQuota = await checkQuota(userId);
    if (overQuota) return Response.json({ error: overQuota }, { status: 429 });

    if ("content" in body) {
      if (body.sessionId) {
        sessionId = body.sessionId;
      } else {
        await ensureUser(userId);
        sessionId = await createSession(userId, persona.slug, body.content.slice(0, 80));
      }
      userMessageId = await addMessage({ sessionId, userId, role: "user", content: body.content });
    } else {
      sessionId = body.sessionId;
      if (!(await deleteMessagesAfter(sessionId, body.regenerateFrom))) {
        return Response.json({ error: "Can only regenerate from one of your messages" }, { status: 400 });
      }
    }

    history = trimMessages(await getMessages(sessionId)).map(({ role, content }) => ({ role, content }));
  } catch (error) {
    console.error("[chat] database error:", error);
    return Response.json({ error: "Internal Server Error" }, { status: 500 });
  }

  let ai: Awaited<ReturnType<typeof streamText>>;
  try {
    ai = await streamText({
      messages: [{ role: "system", content: `${persona.systemPrompt}\n\n${CHAT_STYLE}` }, ...history],
      temperature: 0.7,
      maxTokens: 500,
    });
  } catch (error) {
    console.error("[chat] every AI provider failed:", error);
    return Response.json(
      { error: "The AI is busy right now. Please try again in a moment." },
      { status: 503 }
    );
  }

  const assistantMessageId = crypto.randomUUID();
  const encoder = new TextEncoder();
  const readableStream = new ReadableStream({
    async start(controller) {
      let answer = "";
      try {
        for await (const text of ai.stream) {
          answer += text;
          controller.enqueue(encoder.encode(text));
        }
      } catch (error) {
        // Provider dropped mid-answer, or the browser left. Keep whatever arrived.
        console.error("[chat] stream interrupted:", error);
      }
      // Save before closing: the browser asks for follow-ups right after, and they read this answer from the DB.
      try {
        if (answer) {
          await addMessage({
            id: assistantMessageId,
            sessionId,
            userId,
            role: "assistant",
            content: answer,
            provider: ai.provider,
            model: ai.model,
          });
          await recordUsage(userId, "chat", ai.provider, ai.model);
        }
      } catch (error) {
        console.error("[chat] could not save answer:", error);
      }
      try {
        controller.close();
      } catch {
        // Already closed because the browser disconnected.
      }
    },
  });

  return new Response(readableStream, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "X-Session-Id": sessionId,
      "X-Assistant-Message-Id": assistantMessageId,
      "X-AI-Provider": ai.provider,
      ...(userMessageId && { "X-User-Message-Id": userMessageId }),
    },
  });
}
