import { auth } from "@clerk/nextjs/server";
import { z } from "zod";
import { getOwnedSession, loadSession } from "@/lib/sessions";

/** GET /api/sessions/<id>: one of the signed-in user's conversations (messages + latest scorecard). */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Sign in first" }, { status: 401 });

  const { id } = await params;
  if (!z.uuid().safeParse(id).success) return Response.json({ error: "Invalid id" }, { status: 400 });

  try {
    // Someone else's session looks exactly like a missing one: don't reveal that it exists.
    if (!(await getOwnedSession(id, userId))) return Response.json({ error: "Not found" }, { status: 404 });
    return Response.json(await loadSession(id));
  } catch (error) {
    console.error("Load session error:", error);
    return Response.json({ error: "Failed to load conversation" }, { status: 500 });
  }
}
