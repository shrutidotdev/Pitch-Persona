"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import { motion, AnimatePresence, MotionConfig } from "framer-motion";
import { Send, Loader, Copy, RefreshCw, Zap, Menu, Volume2, VolumeX, Check, CheckCheck } from "lucide-react";
import { toast } from "sonner";
import Image from "next/image";
import { Persona } from "@/app/types/persona";
import { ScoreResponse } from "@/app/types/scorecard";
import type { SessionSummary } from "@/lib/sessions";
import { MAX_MESSAGE_CHARS } from "@/lib/chat";
import { askNotificationPermission, isMuted, notifyReply, playTone, setMuted } from "@/lib/notify";
import { normalizeLines, parseInline } from "@/lib/format";
import { Scorecard } from "./Scorecard";
import { ChatSidebar, overallScore } from "./ChatSidebar";

interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  created_at: string;
  pending?: boolean; // user message not yet saved by the server (one tick)
  error?: boolean;
}

interface LoadedSession {
  sessionId: string;
  messages: Message[];
  scorecard: ScoreResponse | null;
}

const STARTER_PROMPTS = [
  "Roast my pitch — be brutally honest",
  "What's the weakest part of my idea?",
  "Help me simplify my story",
];

const now = () => new Date().toISOString();
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

function dayLabel(iso: string) {
  const d = new Date(iso);
  const yesterday = new Date(Date.now() - 86_400_000);
  if (d.toDateString() === new Date().toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });
}

/** Message text with **bold**, *italic*, `code` and bullets rendered; built from React elements, never raw HTML. */
const FormattedText = ({ text }: { text: string }) =>
  normalizeLines(text).map((line, i) => (
    <Fragment key={i}>
      {i > 0 && "\n"}
      {parseInline(line).map((span, j) =>
        span.bold ? (
          <strong key={j} className="font-semibold">{span.text}</strong>
        ) : span.code ? (
          <code key={j} className="rounded bg-black/30 px-1 font-mono text-[13px]">{span.text}</code>
        ) : span.italic ? (
          <em key={j}>{span.text}</em>
        ) : (
          span.text
        )
      )}
    </Fragment>
  ));

const TypingDots = () => (
  <div className="flex justify-start" aria-label="typing">
    <div className="flex gap-1 rounded-lg rounded-tl-none bg-neutral-800 px-4 py-3.5">
      {[0, 1, 2].map((i) => (
        <motion.span
          key={i}
          className="h-2 w-2 rounded-full bg-neutral-400"
          animate={{ y: [0, -4, 0] }}
          transition={{ repeat: Infinity, duration: 0.9, delay: i * 0.15 }}
        />
      ))}
    </div>
  </div>
);

const ChatInterface = ({ persona }: { persona: Persona }) => {
  const [messages, setMessages] = useState<Message[]>([]);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [isHydrated, setIsHydrated] = useState(false);
  const [scorecard, setScorecard] = useState<ScoreResponse | null>(null);
  const [showScorecard, setShowScorecard] = useState(false);
  const [isScoring, setIsScoring] = useState(false);
  const [followupQuestions, setFollowupQuestions] = useState<string[]>([]);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [muted, setMutedState] = useState(false);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const openSession = (s: LoadedSession | null) => {
    setSessionId(s?.sessionId ?? null);
    setMessages(s?.messages ?? []);
    setScorecard(s?.scorecard ?? null);
    setShowScorecard(false);
    setFollowupQuestions([]);
  };

  // Past conversations + the newest one, from the database, so history follows the user across devices.
  useEffect(() => {
    let cancelled = false;
    setMutedState(isMuted());
    fetch(`/api/sessions?persona=${encodeURIComponent(persona.slug)}`)
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((data: { sessions: SessionSummary[]; current: LoadedSession | null }) => {
        if (cancelled) return;
        setSessions(data.sessions);
        openSession(data.current);
      })
      .catch((error) => {
        console.error("Load history error:", error);
        toast.error("Couldn't load your previous conversations");
      })
      .finally(() => {
        if (!cancelled) setIsHydrated(true);
      });
    return () => {
      cancelled = true;
    };
  }, [persona.slug]);

  const last = messages.at(-1);
  const showTyping = isLoading && !(last?.role === "assistant" && last.content);

  useEffect(() => {
    contentRef.current?.scrollTo({ top: contentRef.current.scrollHeight });
  }, [messages, showTyping, followupQuestions]);

  // Grow the input with its text, up to ~6 lines, like a messaging app.
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 144)}px`;
  }, [input]);

  /** Move a conversation to the top of the sidebar (or add it, the first time). */
  const bumpSession = (id: string, firstMessage: string) =>
    setSessions((prev) => {
      const existing = prev.find((s) => s.id === id);
      const updated = existing
        ? { ...existing, updated_at: now() }
        : { id, title: firstMessage.slice(0, 80), updated_at: now(), scorecards: [] };
      return [updated, ...prev.filter((s) => s.id !== id)];
    });

  // The server owns the history: we send only the new message (or which one to regenerate).
  const streamResponse = async (request: { content: string } | { regenerateFrom: string }) => {
    const response = await fetch("/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ persona: persona.slug, sessionId, ...request }),
    });

    if (!response.ok) {
      const { error } = await response.json().catch(() => ({}));
      throw new Error(error || "Failed to get response");
    }

    // Swap our temporary ids for the real database ids, so "regenerate" can point at them later.
    const newSessionId = response.headers.get("X-Session-Id")!;
    const userMessageId = response.headers.get("X-User-Message-Id");
    const assistantId = response.headers.get("X-Assistant-Message-Id") ?? Date.now().toString();
    setSessionId(newSessionId);
    bumpSession(newSessionId, "content" in request ? request.content : "");
    setMessages((prev) => [
      ...prev.map((m, i) =>
        i === prev.length - 1 && m.role === "user" ? { ...m, id: userMessageId ?? m.id, pending: false } : m
      ),
      { role: "assistant", content: "", id: assistantId, created_at: now() },
    ]);

    const reader = response.body?.getReader();
    if (!reader) return;
    const decoder = new TextDecoder();
    let assistantMessage = "";

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      // stream: true keeps emoji and accented letters intact when they're split across chunks.
      assistantMessage += decoder.decode(value, { stream: true });
      setMessages((prev) => prev.map((m) => (m.id === assistantId ? { ...m, content: assistantMessage } : m)));
    }

    playTone("received");
    notifyReply(`${persona.name} replied`, assistantMessage, persona.image);
    await generateFollowupQuestions(newSessionId);
  };

  const showError = (error: unknown) => {
    console.error("Error:", error);
    setMessages((prev) => [
      ...prev.filter((m) => m.content), // drop the empty reply bubble if the stream died early
      {
        role: "assistant",
        content: error instanceof Error ? error.message : "Sorry, something went wrong. Please try again.",
        id: Date.now().toString(),
        created_at: now(),
        error: true,
      },
    ]);
  };

  const sendMessage = async (content: string) => {
    if (!content.trim() || isLoading) return;

    playTone("sent");
    askNotificationPermission();
    setMessages((prev) => [
      ...prev,
      { role: "user", content: content.trim(), id: Date.now().toString(), created_at: now(), pending: true },
    ]);
    setInput("");
    setFollowupQuestions([]);
    setIsLoading(true);

    try {
      await streamResponse({ content: content.trim() });
    } catch (error) {
      showError(error);
    } finally {
      setIsLoading(false);
    }
  };

  const regenerate = async (userIndex: number) => {
    const userMessage = messages[userIndex];
    if (userMessage?.role !== "user") return;

    setIsLoading(true);
    setFollowupQuestions([]);
    setMessages(messages.slice(0, userIndex + 1));
    try {
      await streamResponse({ regenerateFrom: userMessage.id });
    } catch (error) {
      showError(error);
    } finally {
      setIsLoading(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Desktop: Enter sends, Shift+Enter is a new line. Touch keyboards: Enter is a new line, like WhatsApp.
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
    if (window.matchMedia("(pointer: coarse)").matches) return;
    e.preventDefault();
    sendMessage(input);
  };

  const handleCopy = (content: string) => {
    navigator.clipboard.writeText(content);
    toast.success("Copied!");
  };

  const toggleMute = () => {
    setMuted(!muted);
    setMutedState(!muted);
  };

  const scorePitch = async () => {
    if (messages.length < 2 || !sessionId) {
      toast.error("Have a longer conversation before scoring");
      return;
    }

    setIsScoring(true);
    try {
      const response = await fetch("/api/score-pitch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId }),
      });
      if (!response.ok) {
        const { error } = await response.json().catch(() => ({}));
        throw new Error(error || "Failed to score pitch. Try again.");
      }

      const { data } = await response.json();
      setScorecard(data);
      setShowScorecard(true);
      setSessions((prev) =>
        prev.map((s) => (s.id === sessionId ? { ...s, scorecards: [...s.scorecards, { scores: data, created_at: now() }] } : s))
      );
      toast.success("Pitch scored!");
    } catch (error) {
      console.error("Scoring error:", error);
      toast.error(error instanceof Error ? error.message : "Failed to score pitch. Try again.");
    } finally {
      setIsScoring(false);
    }
  };

  // Takes the id explicitly: right after the first message, the sessionId state hasn't updated yet.
  const generateFollowupQuestions = async (forSessionId: string) => {
    try {
      const response = await fetch("/api/followup-questions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: forSessionId }),
      });
      if (!response.ok) throw new Error("Failed to generate questions");
      const { questions } = await response.json();
      setFollowupQuestions(questions || []);
    } catch (error) {
      console.error("Followup questions error:", error);
      setFollowupQuestions([]);
    }
  };

  const selectSession = async (id: string) => {
    setSidebarOpen(false);
    if (id === sessionId) return;
    try {
      const res = await fetch(`/api/sessions/${id}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      openSession(await res.json());
    } catch (error) {
      console.error("Open session error:", error);
      toast.error("Couldn't open that conversation");
    }
  };

  // Starts a fresh session on the next message; the old conversation stays in the sidebar.
  const newChat = () => {
    openSession(null);
    setSidebarOpen(false);
    inputRef.current?.focus();
  };

  if (!isHydrated) {
    return (
      <div className="fixed inset-0 flex items-center justify-center bg-black">
        <Loader className="h-6 w-6 animate-spin text-yellow-400" />
      </div>
    );
  }

  return (
    <MotionConfig reducedMotion="user">
      <div className="fixed inset-0 flex h-dvh overflow-hidden bg-black font-sans">
        {/* Sidebar: always visible from md up, a drawer on phones */}
        <AnimatePresence>
          {sidebarOpen && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 z-30 bg-black/70 md:hidden"
              onClick={() => setSidebarOpen(false)}
            />
          )}
        </AnimatePresence>
        <aside
          className={`fixed inset-y-0 left-0 z-40 w-[85%] max-w-xs border-r border-white/10 bg-neutral-950 transition-[transform,visibility] duration-200 md:static md:z-auto md:w-80 md:max-w-none md:translate-x-0 lg:w-96 ${
            sidebarOpen ? "visible translate-x-0" : "invisible -translate-x-full md:visible"
          }`}
        >
          <ChatSidebar
            sessions={sessions}
            activeId={sessionId}
            disabled={isLoading}
            onSelect={selectSession}
            onNew={newChat}
            onClose={() => setSidebarOpen(false)}
          />
        </aside>

        <section className="flex min-w-0 flex-1 flex-col">
          {/* Chat header */}
          <header className="flex h-16 shrink-0 items-center gap-2 border-b border-white/10 bg-neutral-950 px-2 sm:px-4">
            <button
              onClick={() => setSidebarOpen(true)}
              className="rounded-full p-2 text-neutral-300 hover:bg-white/5 md:hidden"
              aria-label="Open your pitches"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="relative h-9 w-9 shrink-0 overflow-hidden rounded-full border border-white/15 sm:h-10 sm:w-10">
              <Image src={persona.image} alt="" fill sizes="40px" className="object-cover" />
            </div>
            <div className="min-w-0 flex-1">
              <h1 className="truncate font-bebas text-xl leading-tight tracking-wide text-white sm:text-2xl">
                {persona.name}
              </h1>
              <p className={`truncate text-xs ${isLoading ? "text-yellow-400" : "text-neutral-400"}`} aria-live="polite">
                {isLoading ? "typing…" : persona.title}
              </p>
            </div>

            <button
              onClick={toggleMute}
              className="rounded-full p-2 text-neutral-400 hover:bg-white/5 hover:text-white"
              aria-label={muted ? "Turn sounds on" : "Mute sounds"}
              aria-pressed={muted}
            >
              {muted ? <VolumeX className="h-5 w-5" /> : <Volume2 className="h-5 w-5" />}
            </button>
            {scorecard && (
              <button
                onClick={() => setShowScorecard(true)}
                className="rounded-full bg-yellow-400/15 px-2.5 py-1.5 font-mono text-xs text-yellow-400 hover:bg-yellow-400/25"
                aria-label={`View scorecard, ${overallScore(scorecard)} out of 10`}
              >
                {overallScore(scorecard)}<span className="hidden sm:inline">/10</span>
              </button>
            )}
            <button
              onClick={scorePitch}
              aria-label={isScoring ? "Scoring" : scorecard ? "Rescore pitch" : "Score pitch"}
              disabled={messages.length < 2 || isLoading || isScoring}
              className="flex items-center gap-1.5 rounded-full border border-yellow-400/60 px-3 py-1.5 font-mono text-xs text-yellow-400 hover:bg-yellow-400 hover:text-black disabled:cursor-not-allowed disabled:opacity-30"
            >
              {isScoring ? <Loader className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5" />}
              <span className="hidden sm:inline">{isScoring ? "Scoring" : scorecard ? "Rescore" : "Score"}</span>
            </button>
          </header>

          {/* Messages */}
          <div
            ref={contentRef}
            className="min-h-0 flex-1 overflow-y-auto bg-neutral-950 bg-[radial-gradient(rgba(255,255,255,0.05)_1px,transparent_1px)] [background-size:18px_18px]"
          >
            <div className="mx-auto flex min-h-full max-w-3xl flex-col px-3 py-4 sm:px-6">
              {messages.length === 0 ? (
                <motion.div
                  initial={{ opacity: 0, y: 16 }}
                  animate={{ opacity: 1, y: 0 }}
                  className="m-auto flex flex-col items-center gap-6 py-8 text-center"
                >
                  <div className="relative h-20 w-20 overflow-hidden rounded-full border-2 border-yellow-400/60">
                    <Image src={persona.image} alt={persona.name} fill sizes="80px" className="object-cover" />
                  </div>
                  <div className="space-y-2">
                    <span className="font-mono text-[10px] uppercase tracking-[0.3em] text-yellow-400">Pitch session</span>
                    <h2 className="font-bebas text-4xl tracking-tight text-white sm:text-5xl">Practice your pitch</h2>
                    <p className="mx-auto max-w-md text-sm leading-relaxed text-neutral-400">
                      Share your startup idea or presentation draft. {persona.name} will give you honest feedback and
                      remember what you said earlier.
                    </p>
                  </div>
                  <div className="flex w-full max-w-lg flex-wrap justify-center gap-2">
                    {STARTER_PROMPTS.map((prompt) => (
                      <button
                        key={prompt}
                        onClick={() => sendMessage(prompt)}
                        disabled={isLoading}
                        className="rounded-full border border-white/15 bg-black/40 px-4 py-2 text-sm text-neutral-300 transition-colors hover:border-yellow-400 hover:text-yellow-400 disabled:opacity-50"
                      >
                        {prompt}
                      </button>
                    ))}
                  </div>
                </motion.div>
              ) : (
                <div className="flex flex-col">
                  {messages.map((message, index) => {
                    if (!message.content) return null; // the reply bubble appears with its first words
                    const prev = messages[index - 1];
                    const newDay = !prev || new Date(prev.created_at).toDateString() !== new Date(message.created_at).toDateString();
                    const firstOfGroup = newDay || prev.role !== message.role;
                    const isUser = message.role === "user";
                    const replied = messages.slice(index + 1).some((m) => m.role === "assistant" && m.content);
                    const isLastReply = message.role === "assistant" && index === messages.length - 1 && !isLoading;

                    return (
                      <div key={message.id}>
                        {newDay && (
                          <div className="my-3 flex justify-center">
                            <span className="rounded-md bg-neutral-800/90 px-3 py-1 text-[11px] text-neutral-300 shadow">
                              {dayLabel(message.created_at)}
                            </span>
                          </div>
                        )}
                        <motion.div
                          initial={{ opacity: 0, y: 8 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{ duration: 0.15 }}
                          className={`flex ${isUser ? "justify-end" : "justify-start"} ${firstOfGroup ? "mt-3" : "mt-1"}`}
                        >
                          <div
                            className={`relative max-w-[85%] rounded-lg px-3 pb-1.5 pt-2 shadow sm:max-w-[75%] ${
                              isUser
                                ? `bg-yellow-400 text-black ${firstOfGroup ? "rounded-tr-none" : ""}`
                                : message.error
                                  ? `border border-red-500/40 bg-red-950/70 text-red-100 ${firstOfGroup ? "rounded-tl-none" : ""}`
                                  : `bg-neutral-800 text-neutral-100 ${firstOfGroup ? "rounded-tl-none" : ""}`
                            }`}
                          >
                            {firstOfGroup && (
                              <span
                                aria-hidden
                                className={`absolute top-0 h-0 w-0 border-t-[10px] ${
                                  isUser
                                    ? "-right-2.5 border-r-[10px] border-r-transparent border-t-yellow-400"
                                    : `-left-2.5 border-l-[10px] border-l-transparent ${message.error ? "border-t-red-950" : "border-t-neutral-800"}`
                                }`}
                              />
                            )}
                            <p className="whitespace-pre-wrap break-words text-[15px] leading-relaxed">
                              <FormattedText text={message.content} />
                            </p>
                            <div
                              className={`-mb-0.5 mt-0.5 flex items-center justify-end gap-1 text-[11px] ${
                                isUser ? "text-black/60" : "text-neutral-400"
                              }`}
                            >
                              <time dateTime={message.created_at}>{timeOf(message.created_at)}</time>
                              {isUser &&
                                (message.pending ? (
                                  <Check className="h-3.5 w-3.5" aria-label="Sending" />
                                ) : (
                                  <CheckCheck
                                    className={`h-3.5 w-3.5 ${replied ? "text-sky-700" : ""}`}
                                    aria-label={replied ? "Read" : "Delivered"}
                                  />
                                ))}
                            </div>
                          </div>
                        </motion.div>

                        {isLastReply && !message.error && (
                          <div className="ml-1 mt-1 flex gap-1">
                            <button
                              onClick={() => handleCopy(message.content)}
                              className="flex items-center gap-1 rounded-full px-2.5 py-1 text-xs text-neutral-400 hover:bg-white/5 hover:text-white"
                            >
                              <Copy className="h-3 w-3" /> Copy
                            </button>
                            <button
                              onClick={() => regenerate(index - 1)}
                              className="flex items-center gap-1 rounded-full px-2.5 py-1 text-xs text-neutral-400 hover:bg-white/5 hover:text-white"
                            >
                              <RefreshCw className="h-3 w-3" /> Retry
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {showTyping && (
                    <div className="mt-3">
                      <TypingDots />
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Follow-up suggestions, like quick replies */}
          <AnimatePresence>
            {followupQuestions.length > 0 && !isLoading && (
              <motion.div
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                className="flex shrink-0 gap-2 overflow-x-auto [scrollbar-width:none] border-t border-white/5 bg-neutral-950 px-3 py-2 sm:px-4"
              >
                {followupQuestions.map((question) => (
                  <button
                    key={question}
                    onClick={() => sendMessage(question)}
                    className="max-w-[80vw] shrink-0 truncate rounded-full border border-yellow-400/40 px-3 py-1.5 text-xs text-yellow-300 hover:bg-yellow-400/10 sm:max-w-sm"
                    title={question}
                  >
                    {question}
                  </button>
                ))}
              </motion.div>
            )}
          </AnimatePresence>

          {/* Composer */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendMessage(input);
            }}
            className="flex shrink-0 items-end gap-2 border-t border-white/10 bg-neutral-950 px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-2 sm:px-4"
          >
            <label htmlFor="chat-input" className="sr-only">
              Message {persona.name}
            </label>
            <textarea
              id="chat-input"
              ref={inputRef}
              rows={1}
              value={input}
              maxLength={MAX_MESSAGE_CHARS}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={isLoading}
              placeholder={`Message ${persona.name}`}
              className="max-h-36 min-h-11 flex-1 resize-none rounded-3xl border border-white/10 bg-neutral-800 px-4 py-2.5 text-base leading-6 text-white outline-none placeholder:text-neutral-500 focus:border-yellow-400/60 disabled:opacity-60"
            />
            <button
              type="submit"
              disabled={isLoading || !input.trim()}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-yellow-400 text-black transition-transform hover:bg-yellow-300 active:scale-95 disabled:opacity-40"
              aria-label="Send"
            >
              {isLoading ? <Loader className="h-5 w-5 animate-spin" /> : <Send className="h-5 w-5" />}
            </button>
          </form>
        </section>

        <AnimatePresence>
          {showScorecard && scorecard && <Scorecard score={scorecard} onClose={() => setShowScorecard(false)} />}
        </AnimatePresence>
      </div>
    </MotionConfig>
  );
};

export default ChatInterface;
