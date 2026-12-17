import { z } from "zod";
import type { ScoreResponse } from "@/app/types/scorecard";

const score = z.number().min(0).max(10);
const line = z.string().trim().min(1);

// `satisfies` makes TypeScript fail if this schema and the ScoreResponse type the UI uses ever drift apart.
export const ScoreSchema = z.object({
  problemClarity: score,
  marketSize: score,
  solutionUniqueness: score,
  monetization: score,
  storytelling: score,
  summary: line,
  feedback: z.object({
    problemClarity: line,
    marketSize: line,
    solutionUniqueness: line,
    monetization: line,
    storytelling: line,
  }),
}) satisfies z.ZodType<ScoreResponse>;

export const FollowupSchema = z.object({
  questions: z.array(line).min(1).max(5),
});
