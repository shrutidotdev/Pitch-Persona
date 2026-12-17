import { NextRequest } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { getPersonaBySlug } from "@/lib/personas";
import { listSessions, loadSession } from "@/lib/sessions";

/** GET /api/sessions?persona=<slug>: the user's past conversations with that persona, plus the newest one opened. */
export async function GET(req: NextRequest) {
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Sign in first" }, { status: 401 });

  const persona = getPersonaBySlug(req.nextUrl.searchParams.get("persona") ?? "");
  if (!persona) return Response.json({ error: "Invalid persona" }, { status: 400 });

  try {
    const sessions = await listSessions(userId, persona.slug);
    const current = sessions[0] ? await loadSession(sessions[0].id) : null;
    return Response.json({ sessions, current });
  } catch (error) {
    console.error("Load sessions error:", error);
    return Response.json({ error: "Failed to load conversations" }, { status: 500 });
  }
}
