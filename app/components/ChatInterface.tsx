"use client";

import { Input } from "@/components/ui/input";
import { useEffect, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Send, Loader, Copy, RefreshCw, ArrowLeft, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { Persona } from "@/app/types/persona";
import { ScoreResponse } from "@/app/types/scorecard";
import { Scorecard } from "./Scorecard";
import { useRouter } from "next/navigation";
import Image from "next/image";

interface Message {
  role: "user" | "assistant";
  content: string;
  id: string;
}

interface ChatInterfaceProps {
  persona: Persona;
}

const STARTER_PROMPTS = [
  "Roast my pitch — be brutally honest",
  "What's the weakest part of my idea?",
  "Help me simplify my story",
];

const MessageBubble = ({ message }: { message: Message }) => {
  const isUser = message.role === "user";

  return (
    <div className={`flex ${isUser ? "justify-end" : "justify-start"}`}>
      <div
        className={`px-5 py-3.5 font-mono text-sm leading-relaxed max-w-[75%] ${
          isUser
            ? "bg-yellow-400 text-black"
            : "bg-neutral-900 text-white border border-white/10"
        }`}
      >
        <p className="whitespace-pre-wrap break-words">{message.content}</p>
      </div>
    </div>
  );
};

const ChatInterface = ({ persona }: ChatInterfaceProps) => {
  const router = useRouter();
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [isHydrated, setIsHydrated] = useState(false);
  const [scorecard, setScorecard] = useState<ScoreResponse | null>(null);
  const [isScoring, setIsScoring] = useState(false);
  const [followupQuestions, setFollowupQuestions] = useState<string[]>([]);
  const [isGeneratingFollowups, setIsGeneratingFollowups] = useState(false);
  const contentRef = useRef<HTMLDivElement | null>(null);

  const [sessionId, setSessionId] = useState<string | null>(null);

  // Load this persona's latest conversation from the database, so history follows the user across devices.
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/sessions?persona=${encodeURIComponent(persona.slug)}`)
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((data) => {
        if (cancelled) return;
        setSessionId(data.sessionId);
        setMessages(data.messages);
        setScorecard(data.scorecard);
      })
      .catch((error) => {
        console.error("Load history error:", error);
        toast.error("Couldn't load your previous conversation");
      })
      .finally(() => {
        if (!cancelled) setIsHydrated(true);
      });
    return () => {
      cancelled = true;
    };
  }, [persona.slug]);

  const scrollToBottom = () => {
    if (contentRef.current) {
      contentRef.current.scrollTop = contentRef.current.scrollHeight;
    }
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages]);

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
    setMessages((prev) => [
      ...prev.map((m, i) =>
        userMessageId && i === prev.length - 1 && m.role === "user" ? { ...m, id: userMessageId } : m
      ),
      { role: "assistant", content: "", id: assistantId },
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
      setMessages((prev) =>
        prev.map((m) => (m.id === assistantId ? { ...m, content: assistantMessage } : m))
      );
    }

    await generateFollowupQuestions(newSessionId);
  };

  const sendMessage = async (content: string) => {
    if (!content.trim() || isLoading) return;

    const userMessage: Message = {
      role: "user",
      content: content.trim(),
      id: Date.now().toString(),
    };

    setMessages((prev) => [...prev, userMessage]);
    setInput("");
    setIsLoading(true);

    try {
      await streamResponse({ content: userMessage.content });
    } catch (error) {
      console.error("Error:", error);
      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          content: error instanceof Error ? error.message : "Sorry, I encountered an error. Please try again.",
          id: Date.now().toString(),
        },
      ]);
    } finally {
      setIsLoading(false);
    }
  };

  const regenerate = async (messageIndex: number) => {
    const userMessage = messages[messageIndex];
    if (userMessage.role !== "user") return;

    setIsLoading(true);
    setMessages(messages.slice(0, messageIndex + 1));

    try {
      await streamResponse({ regenerateFrom: userMessage.id });
    } catch (error) {
      console.error("Error:", error);
      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          content: "Sorry, I encountered an error. Please try again.",
          id: Date.now().toString(),
        },
      ]);
    } finally {
      setIsLoading(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    sendMessage(input);
  };

  const handleCopy = (content: string) => {
    navigator.clipboard.writeText(content);
    toast.success("Copied!");
  };

  const handleRetry = async (index: number) => {
    await regenerate(index - 1);
    toast.success("Response regenerated!");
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

      if (!response.ok) throw new Error("Failed to score pitch");

      const { data } = await response.json();
      setScorecard(data);
      toast.success("Pitch scored!");
    } catch (error) {
      console.error("Scoring error:", error);
      toast.error("Failed to score pitch. Try again.");
    } finally {
      setIsScoring(false);
    }
  };

  // Takes the id explicitly: right after the first message, the sessionId state hasn't updated yet.
  const generateFollowupQuestions = async (forSessionId: string) => {
    setIsGeneratingFollowups(true);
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
    } finally {
      setIsGeneratingFollowups(false);
    }
  };

  const handleClearChat = () => {
    // Starts a fresh session on the next message; the old conversation stays saved.
    setSessionId(null);
    setMessages([]);
    setFollowupQuestions([]);
    setScorecard(null);
    toast.success("New conversation started");
  };

  if (!isHydrated) {
    return (
      <div className="flex items-center justify-center h-screen bg-black">
        <Loader className="w-6 h-6 text-yellow-400 animate-spin" />
      </div>
    );
  }

  return (
    <div className="flex flex-col h-screen bg-black">
      {/* Header */}
      <header className="shrink-0 flex items-center justify-between border-b border-white/10 px-4 md:px-8 py-4">
        <button
          onClick={() => router.push("/")}
          className="flex items-center gap-2 font-mono text-xs uppercase tracking-wider text-neutral-400 hover:text-yellow-400 transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          <span className="hidden sm:inline">Back</span>
        </button>

        <div className="flex items-center gap-3">
          <div className="relative w-8 h-8 overflow-hidden border border-white/20">
            <Image
              src={persona.image}
              alt={persona.name}
              fill
              className="object-cover"
            />
          </div>
          <div>
            <p className="font-mono text-[9px] uppercase tracking-[0.2em] text-yellow-400 leading-none">
              {persona.title}
            </p>
            <h1 className="font-bebas text-xl md:text-2xl text-white tracking-wide leading-tight">
              {persona.name}
            </h1>
          </div>
        </div>

        <button
          onClick={handleClearChat}
          disabled={messages.length === 0 || isLoading}
          className="font-mono text-xs text-white disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
        >
          Clear
        </button>

        <button
          onClick={scorePitch}
          disabled={messages.length < 2 || isLoading || isScoring}
          className="font-mono text-xs text-white hover:text-yellow-400 disabled:opacity-30 disabled:cursor-not-allowed transition-colors flex items-center gap-1.5"
        >
          {isScoring ? (
            <>
              <Loader className="w-3 h-3 animate-spin" />
              <span className="hidden sm:inline">Scoring...</span>
            </>
          ) : (
            <>
              <Zap className="w-3 h-3" />
              <span className="hidden sm:inline">Score</span>
            </>
          )}
        </button>
      </header>

      {/* Messages */}
      <div
        ref={contentRef}
        className="flex-1 min-h-0 overflow-y-auto px-4 md:px-8 py-6 md:py-10"
      >
        <div className="mx-auto max-w-3xl h-full">
          <AnimatePresence mode="popLayout">
            {messages.length === 0 ? (
              <motion.div
                key="empty-state"
                initial={{ opacity: 0, y: 16 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                className="flex flex-col items-center justify-center h-full min-h-[60vh] text-center gap-8"
              >
                <div className="space-y-3">
                  <span className="font-mono text-[10px] uppercase tracking-[0.3em] text-yellow-400">
                    02 / PITCH SESSION
                  </span>
                  <h2 className="font-bebas text-4xl md:text-5xl text-white tracking-tight">
                    PRACTICE YOUR PITCH
                  </h2>
                  <p className="font-mono text-sm text-neutral-400 max-w-md mx-auto leading-relaxed">
                    Share your startup idea or presentation draft.{" "}
                    {persona.name} will give you honest feedback — and remember
                    what you said earlier.
                  </p>
                </div>

                <div className="flex flex-col sm:flex-row flex-wrap gap-3 justify-center w-full max-w-lg">
                  {STARTER_PROMPTS.map((prompt) => (
                    <button
                      key={prompt}
                      onClick={() => sendMessage(prompt)}
                      disabled={isLoading}
                      className="px-4 py-2.5 border border-white/15 font-mono text-xs text-neutral-300 hover:border-yellow-400 hover:text-yellow-400 transition-colors disabled:opacity-50"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </motion.div>
            ) : (
              <motion.div
                key="messages"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                className="space-y-6 pb-4"
              >
                {messages.map((message, index) => (
                  <motion.div
                    key={message.id}
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.2 }}
                  >
                    <MessageBubble message={message} />

                    {message.role === "assistant" &&
                      index === messages.length - 1 &&
                      !isLoading &&
                      message.content && (
                        <div className="flex gap-2 mt-2 ml-1">
                          <Button
                            onClick={() => handleCopy(message.content)}
                            variant="ghost"
                            size="sm"
                            className="font-mono text-xs text-white hover:text-white hover:bg-white/5"
                          >
                            <Copy className="w-3 h-3" />
                            Copy
                          </Button>
                          <Button
                            onClick={() => handleRetry(index)}
                            disabled={isLoading}
                            variant="ghost"
                            size="sm"
                            className="font-mono text-xs text-white hover:text-white hover:bg-white/5"
                          >
                            <RefreshCw className="w-3 h-3" />
                            Retry
                          </Button>
                          <Button
                            onClick={scorePitch}
                            disabled={isLoading || isScoring || messages.length < 2}
                            variant="ghost"
                            size="sm"
                            className="font-mono text-xs text-white hover:text-yellow-400 hover:bg-yellow-400/5"
                          >
                            {isScoring ? (
                              <Loader className="w-3 h-3 animate-spin" />
                            ) : (
                              <Zap className="w-3 h-3" />
                            )}
                            {isScoring ? "Scoring" : "Score"}
                          </Button>
                        </div>
                      )}
                  </motion.div>
                ))}

                <AnimatePresence>
                  {isLoading && (
                    <motion.div
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -10 }}
                    >
                      <div className="inline-flex items-center gap-2 px-4 py-3 bg-neutral-900 border border-white/10">
                        <Loader className="w-4 h-4 text-yellow-400 animate-spin" />
                        <span className="font-mono text-sm text-neutral-300">
                          {persona.name} is typing...
                        </span>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>

                {/* Follow-up Questions */}
                <AnimatePresence>
                  {followupQuestions.length > 0 && !isLoading && (
                    <motion.div
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -10 }}
                      className="space-y-2 mt-4"
                    >
                      <p className="font-mono text-[10px] uppercase tracking-widest text-neutral-500">
                        💡 Ask instead:
                      </p>
                      <div className="flex flex-col gap-2">
                        {followupQuestions.map((question, idx) => (
                          <button
                            key={idx}
                            onClick={() => {
                              sendMessage(question);
                              setFollowupQuestions([]);
                            }}
                            disabled={isLoading}
                            className="text-left px-3 py-2 text-xs font-mono text-neutral-300 bg-neutral-900 border border-white/10 hover:border-yellow-400 hover:text-yellow-400 transition-colors disabled:opacity-50"
                          >
                            {question}
                          </button>
                        ))}
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>

      {/* Input */}
      <footer className="shrink-0 border-t border-white/10 px-4 md:px-8 py-4 md:py-5 bg-black">
        <form onSubmit={handleSubmit} className="mx-auto max-w-3xl">
          <div className="flex gap-3 items-center">
            <Input
              type="text"
              placeholder={`Pitch your idea to ${persona.name}...`}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              disabled={isLoading}
              className="flex-1 h-12 bg-neutral-900 text-white border-white/15 font-mono text-sm placeholder:text-white focus:border-yellow-400 focus:ring-yellow-400/20 disabled:opacity-50"
            />
            <Button
              type="submit"
              disabled={isLoading || !input.trim()}
              className="font-bebas text-lg px-6 h-12 bg-yellow-400 text-black hover:bg-yellow-300 disabled:opacity-40 shrink-0"
            >
              {isLoading ? (
                <Loader className="w-4 h-4 animate-spin" />
              ) : (
                <>
                  <Send className="w-4 h-4" />
                  Send
                </>
              )}
            </Button>
          </div>
        </form>
      </footer>

      <AnimatePresence>
        {scorecard && (
          <Scorecard
            score={scorecard}
            onClose={() => setScorecard(null)}
          />
        )}
      </AnimatePresence>
    </div>
  );
};

export default ChatInterface;
