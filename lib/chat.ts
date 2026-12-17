export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

/** Longest message a user may send; stops one paste from filling the model's context window. */
export const MAX_MESSAGE_CHARS = 4000;

/** Keep only the last N messages so the prompt stays inside the model's context window and token budget. */
export function trimMessages<T extends ChatMessage>(messages: T[], max = 20): T[] {
  const valid = messages.filter(
    (m) => m.content.trim() && (m.role === "user" || m.role === "assistant")
  );
  return valid.slice(-max);
}
