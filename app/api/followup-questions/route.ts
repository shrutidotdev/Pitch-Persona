import { NextRequest } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { z } from "zod";
import { generateJSON } from "@/lib/ai/generate";
import { FollowupSchema } from "@/lib/ai/schemas";
import { trimMessages } from "@/lib/chat";
import { getMessages, getOwnedSession } from "@/lib/sessions";
import { checkQuota, recordUsage } from "@/lib/rateLimit";

const FOLLOWUP_PROMPT = `You are a helpful pitch coach. Based on the conversation so far, generate 3 insightful follow-up questions the user might want to ask next.

Return ONLY valid JSON with this exact structure:
{
  "questions": [
    "<question 1 - start with a verb, be specific to their pitch>",
    "<question 2 - probe deeper into their idea>",
    "<question 3 - challenge them constructively>"
  ]
}

Rules:
- Questions should be 5-12 words
- Be specific to what they shared
- Each should explore a different angle
- No preamble, just valid JSON`;

const Body = z.object({ sessionId: z.uuid() });

export async function POST(req: NextRequest) {
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Sign in first" }, { status: 401 });

  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "sessionId required" }, { status: 400 });

  try {
    if (!(await getOwnedSession(parsed.data.sessionId, userId))) {
      return Response.json({ error: "Conversation not found" }, { status: 404 });
    }
    // Follow-ups are a nice-to-have: when the user is over quota, the UI just shows none.
    const overQuota = await checkQuota(userId);
    if (overQuota) return Response.json({ error: overQuota }, { status: 429 });

    const messages = trimMessages(await getMessages(parsed.data.sessionId));
    if (messages.length < 2) {
      return Response.json({ error: "At least 2 messages required" }, { status: 400 });
    }

    const { data, provider, model } = await generateJSON(
      {
        messages: [
          { role: "system", content: FOLLOWUP_PROMPT },
          ...messages.map(({ role, content }) => ({ role, content })),
        ],
        temperature: 0.8,
        maxTokens: 200,
      },
      FollowupSchema
    );

    await recordUsage(userId, "followup", provider, model);
    return Response.json({ success: true, questions: data.questions });
  } catch (error) {
    console.error("Followup questions error:", error);
    return Response.json({ error: "Failed to generate questions" }, { status: 500 });
  }
}
