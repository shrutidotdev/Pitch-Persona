"use client";

import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer } from "recharts";
import { Plus, X, TrendingUp, ArrowLeft } from "lucide-react";
import { UserButton } from "@clerk/nextjs";
import Link from "next/link";
import type { ScoreResponse } from "@/app/types/scorecard";
import type { SessionSummary } from "@/lib/sessions";

/** Average of the five dimensions, one decimal. */
export const overallScore = (s: ScoreResponse) =>
  Math.round(((s.problemClarity + s.marketSize + s.solutionUniqueness + s.monetization + s.storytelling) / 5) * 10) / 10;

/** WhatsApp-style: time today, weekday this week, date before that. */
export function shortTime(iso: string) {
  const d = new Date(iso);
  const days = (Date.now() - d.getTime()) / 86_400_000;
  if (d.toDateString() === new Date().toDateString()) return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (days < 6) return d.toLocaleDateString([], { weekday: "short" });
  return d.toLocaleDateString([], { day: "numeric", month: "short" });
}

interface ChatSidebarProps {
  sessions: SessionSummary[];
  activeId: string | null;
  disabled: boolean;
  onSelect: (id: string) => void;
  onNew: () => void;
  onClose: () => void;
}

export function ChatSidebar({ sessions, activeId, disabled, onSelect, onNew, onClose }: ChatSidebarProps) {
  // Every scored attempt with this persona, oldest first: the "am I getting better?" line.
  const points = sessions
    .flatMap((s) => s.scorecards.map((c) => ({ at: c.created_at, score: overallScore(c.scores) })))
    .sort((a, b) => a.at.localeCompare(b.at))
    .map((p, i) => ({ ...p, attempt: i + 1 }));
  const first = points[0]?.score;
  const latest = points.at(-1)?.score;
  const best = points.length ? Math.max(...points.map((p) => p.score)) : undefined;
  const change = first !== undefined && latest !== undefined ? Math.round((latest - first) * 10) / 10 : 0;

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-16 shrink-0 items-center justify-between gap-2 border-b border-white/10 px-4">
        <Link
          href="/"
          className="flex items-center gap-2 font-mono text-xs uppercase tracking-wider text-neutral-400 hover:text-yellow-400"
        >
          <ArrowLeft className="h-4 w-4" />
          Coaches
        </Link>
        <div className="flex items-center gap-1">
          <UserButton />
          <button
            onClick={onClose}
            className="rounded-full p-2 text-neutral-400 hover:bg-white/5 hover:text-white md:hidden"
            aria-label="Close sidebar"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      </div>

      <div className="p-3">
        <button
          onClick={onNew}
          disabled={disabled}
          className="flex w-full items-center justify-center gap-2 rounded-full bg-yellow-400 px-4 py-2.5 font-bebas text-lg tracking-wide text-black hover:bg-yellow-300 disabled:opacity-40"
        >
          <Plus className="h-4 w-4" />
          New pitch
        </button>
      </div>

      {/* Progress chart */}
      <section className="mx-3 mb-3 rounded-lg border border-white/10 bg-neutral-900/60 p-3">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.2em] text-yellow-400">
            <TrendingUp className="h-3.5 w-3.5" /> Score progress
          </h2>
          {points.length > 1 && (
            <span className={`font-mono text-xs ${change >= 0 ? "text-emerald-400" : "text-red-400"}`}>
              {change >= 0 ? "+" : ""}
              {change}
            </span>
          )}
        </div>

        {points.length === 0 ? (
          <p className="py-4 text-center font-mono text-xs leading-relaxed text-neutral-500">
            Score a pitch to start tracking your progress.
          </p>
        ) : (
          <>
            <div className="h-28" role="img" aria-label={`Overall score over ${points.length} scored attempts, latest ${latest} out of 10`}>
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={points} margin={{ top: 6, right: 6, bottom: 0, left: -28 }}>
                  <XAxis dataKey="attempt" tick={{ fill: "#737373", fontSize: 10 }} tickLine={false} axisLine={false} />
                  <YAxis domain={[0, 10]} ticks={[0, 5, 10]} tick={{ fill: "#737373", fontSize: 10 }} tickLine={false} axisLine={false} />
                  <Tooltip
                    contentStyle={{ background: "#171717", border: "1px solid rgba(255,255,255,0.1)", fontSize: 12 }}
                    labelFormatter={(n) => `Attempt ${n}`}
                    formatter={(v) => [`${v} / 10`, "Overall"]}
                  />
                  <Line type="monotone" dataKey="score" stroke="#facc15" strokeWidth={2} dot={{ r: 3, fill: "#facc15" }} />
                </LineChart>
              </ResponsiveContainer>
            </div>
            <dl className="mt-2 grid grid-cols-3 gap-2 text-center">
              {[
                ["Attempts", points.length],
                ["Latest", latest],
                ["Best", best],
              ].map(([label, value]) => (
                <div key={label} className="rounded bg-black/40 py-1.5">
                  <dt className="font-mono text-[9px] uppercase tracking-wider text-neutral-500">{label}</dt>
                  <dd className="font-bebas text-xl text-white">{value}</dd>
                </div>
              ))}
            </dl>
          </>
        )}
      </section>

      {/* Past conversations */}
      <h2 className="px-4 pb-1 font-mono text-[10px] uppercase tracking-[0.2em] text-neutral-500">Your pitches</h2>
      <ul className="min-h-0 flex-1 overflow-y-auto pb-[env(safe-area-inset-bottom)]">
        {sessions.length === 0 && (
          <li className="px-4 py-6 font-mono text-xs text-neutral-500">No conversations yet.</li>
        )}
        {sessions.map((s) => {
          const lastScore = s.scorecards.at(-1);
          return (
            <li key={s.id}>
              <button
                onClick={() => onSelect(s.id)}
                disabled={disabled}
                aria-current={s.id === activeId}
                className={`flex w-full items-center gap-3 border-b border-white/5 px-4 py-3 text-left transition-colors hover:bg-white/5 disabled:opacity-50 ${
                  s.id === activeId ? "bg-white/10" : ""
                }`}
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm text-white">{s.title || "Untitled pitch"}</p>
                  <p className="font-mono text-[11px] text-neutral-500">{shortTime(s.updated_at)}</p>
                </div>
                {lastScore && (
                  <span className="shrink-0 rounded-full bg-yellow-400/15 px-2 py-0.5 font-mono text-xs text-yellow-400">
                    {overallScore(lastScore.scores)}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
