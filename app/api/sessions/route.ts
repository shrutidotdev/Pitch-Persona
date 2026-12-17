import { NextRequest } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { getPersonaBySlug } from "@/lib/personas";
import { loadLatestSession } from "@/lib/sessions";

/** GET /api/sessions?persona=<slug>: the signed-in user's latest conversation with that persona. */
export async function GET(req: NextRequest) {
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Sign in first" }, { status: 401 });

  const persona = getPersonaBySlug(req.nextUrl.searchParams.get("persona") ?? "");
  if (!persona) return Response.json({ error: "Invalid persona" }, { status: 400 });

  try {
    return Response.json(await loadLatestSession(userId, persona.slug));
  } catch (error) {
    console.error("Load session error:", error);
    return Response.json({ error: "Failed to load conversation" }, { status: 500 });
  }
}
