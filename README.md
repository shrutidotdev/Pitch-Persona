# Pitch Persona

Practice your startup pitch with AI coaches inspired by iconic leaders — then refine your story before you build slides.

**Stack:** Next.js 16 · OpenAI streaming API · Tailwind CSS · Framer Motion

---

## What it does

- Pick a pitch coach (Steve Jobs, Oprah, Elon Musk, Gary Vee)
- Multi-turn pitch practice with **streaming** AI responses
- Coaches **remember** your earlier messages in the conversation
- Conversations persist in **localStorage** (survive page refresh)

---

## Architecture

```
Browser (ChatInterface)
  → POST /chat  { persona, sessionId, content }      (Clerk auth required)
    → lib/rateLimit.ts  (30 user messages / hour, counted in Postgres)
    → lib/sessions.ts   (save user message, load history from Supabase)
    → lib/chat.ts       (trim history to last 20 messages)
    → lib/ai/generate.ts → Gemini, falls back to Groq (streaming)
    → save assistant reply + which provider answered
  ← text/plain stream → UI renders token-by-token

Clerk webhook → /api/webhooks/clerk → users table (upsert)
Score / follow-ups → lib/ai generateJSON → Zod-validated JSON → scorecards table
```

---

## What broke & how I fixed it

### Bug: Personas had amnesia

**Symptom:** Follow-up questions like *"Can you expand on that?"* got generic or wrong answers, even though the chat UI showed full history.

**Cause:** The frontend kept all messages in React state, but `POST /chat` only forwarded the **latest** user string to OpenAI — so every request looked like a brand-new one-turn conversation.

**Fix:**
1. Changed the API to accept a `messages[]` array instead of a single `message` string
2. Updated `ChatInterface` to send the full conversation history on every request
3. Added `trimMessages()` in `lib/chat.ts` to cap history at 20 messages (keeps us within the context window)

**Lesson:** Always trace the full request payload end-to-end. UI state and API input can drift apart silently.

---

## Run locally

```bash
bun install
cp .env.example .env   # fill in Gemini, Groq, Supabase and Clerk keys
# then run supabase/schema.sql once in Supabase → SQL Editor
bun dev
```

Open [http://localhost:3000](http://localhost:3000), pick a coach, and start pitching.

---

## Project structure

```
lib/
  personas.ts     # Single source of truth — UI metadata + system prompts
  chat.ts         # Message trimming + localStorage key helper
app/
  chat/route.ts   # Streaming OpenAI API route
  components/
    ChatInterface.tsx   # Chat UI, history, localStorage
    PersonaSection.tsx  # Landing page persona grid
```
