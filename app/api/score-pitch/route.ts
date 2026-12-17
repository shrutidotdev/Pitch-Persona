import { NextRequest } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { z } from "zod";
import { generateJSON } from "@/lib/ai/generate";
import { ScoreSchema } from "@/lib/ai/schemas";
import { trimMessages } from "@/lib/chat";
import { getMessages, getOwnedSession, saveScorecard } from "@/lib/sessions";
import { checkQuota, recordUsage } from "@/lib/rateLimit";

const SCORING_PROMPT = `You are an expert pitch coach evaluating startup pitches. Analyze the following pitch conversation and score it across 5 key dimensions on a scale of 1-10.

Score on these dimensions:
1. Problem Clarity (0-10): How clearly does the pitcher define the problem?
2. Market Size (0-10): Is the addressable market well-articulated and realistic?
3. Solution Uniqueness (0-10): How differentiated and innovative is the proposed solution?
4. Monetization (0-10): Is the business model clear and viable?
5. Storytelling (0-10): How engaging and compelling is the narrative?

Return ONLY valid JSON with this exact structure (no markdown, no backticks):
{
  "problemClarity": <number 0-10>,
  "marketSize": <number 0-10>,
  "solutionUniqueness": <number 0-10>,
  "monetization": <number 0-10>,
  "storytelling": <number 0-10>,
  "summary": "<2-sentence summary of the pitch>",
  "feedback": {
    "problemClarity": "<1-line specific feedback>",
    "marketSize": "<1-line specific feedback>",
    "solutionUniqueness": "<1-line specific feedback>",
    "monetization": "<1-line specific feedback>",
    "storytelling": "<1-line specific feedback>"
  }
}`;

// Scoring sees more of the conversation than chat replies do, but is still capped to fit the context window.
const MAX_SCORED_MESSAGES = 50;

const Body = z.object({ sessionId: z.uuid() });

export async function POST(req: NextRequest) {
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Sign in first" }, { status: 401 });

  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "sessionId required" }, { status: 400 });
  const { sessionId } = parsed.data;

  try {
    if (!(await getOwnedSession(sessionId, userId))) {
      return Response.json({ error: "Conversation not found" }, { status: 404 });
    }
    const overQuota = await checkQuota(userId);
    if (overQuota) return Response.json({ error: overQuota }, { status: 429 });

    const messages = trimMessages(await getMessages(sessionId), MAX_SCORED_MESSAGES);
    if (messages.length === 0) {
      return Response.json({ error: "Messages array required" }, { status: 400 });
    }

    // Build conversation context
    const conversationText = messages
      .map((m) => `${m.role === "user" ? "Pitcher" : "Coach"}: ${m.content}`)
      .join("\n\n");

    const { data, provider, model } = await generateJSON(
      {
        messages: [
          { role: "system", content: SCORING_PROMPT },
          { role: "user", content: `Here's the pitch conversation:\n\n${conversationText}` },
        ],
        temperature: 0.7,
        maxTokens: 500,
      },
      ScoreSchema
    );

    // The user still gets their score if saving it fails.
    await saveScorecard(sessionId, data, provider, model).catch((error) =>
      console.error("Could not save scorecard:", error)
    );
    await recordUsage(userId, "score", provider, model);

    return Response.json({
      success: true,
      data,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error("Score API Error:", error);
    return Response.json({ error: "Failed to score pitch" }, { status: 500 });
  }
}
