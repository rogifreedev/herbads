import { MAX_COPY_VARIANTS } from "@/lib/batch-launch-copy";

export const COPY_LANGUAGES = ["de", "it", "en", "fr", "es", "nl"] as const;
export type CopyLanguage = (typeof COPY_LANGUAGES)[number];
export const MAX_COPY_BRIEFING = 5000;
export const GENERATED_TEXT_LIMIT = 2000;
export const GENERATED_HEADLINE_LIMIT = 80;
export type GeneratedBatchCopy = { primaryTexts: string[]; headlines: string[] };
export type BatchCopyBrief = {
  accountId: string;
  briefing: string;
  language: CopyLanguage;
  batchName: string;
  campaignName: string;
  callToAction: string;
};
export const COPY_GENERATION_ERRORS = [
  "invalidInput", "unauthorized", "accessDenied", "unavailable", "providerError", "timeout", "invalidResult", "busy"
] as const;
export type CopyGenerationErrorCode = (typeof COPY_GENERATION_ERRORS)[number];

export class CopyGenerationError extends Error {
  constructor(public code: CopyGenerationErrorCode, public status = 400) {
    super(code);
  }
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function parseBatchCopyBrief(value: unknown): BatchCopyBrief {
  const input = record(value);
  const text = (key: string, max: number, min = 0) => {
    const raw = input[key] ?? "";
    if (typeof raw !== "string" || raw.length > max || raw.trim().length < min)
      throw new CopyGenerationError("invalidInput");
    return raw.trim();
  };
  if (!COPY_LANGUAGES.includes(input.language as CopyLanguage)) throw new CopyGenerationError("invalidInput");
  return {
    accountId: text("accountId", 100, 1),
    briefing: text("briefing", MAX_COPY_BRIEFING, 10),
    language: input.language as CopyLanguage,
    batchName: text("batchName", 300),
    campaignName: text("campaignName", 300),
    callToAction: text("callToAction", 50)
  };
}

export function parseGeneratedBatchCopy(value: unknown): GeneratedBatchCopy {
  const input = record(value);
  const variants = (key: string, max: number) => {
    const values = input[key];
    if (!Array.isArray(values) || values.length !== MAX_COPY_VARIANTS ||
      values.some((item) => typeof item !== "string" || !item.trim() || item.length > max))
      throw new CopyGenerationError("invalidResult", 502);
    const texts = values.map((item: string) => item.trim());
    if (new Set(texts.map((text) => text.toLowerCase())).size !== MAX_COPY_VARIANTS)
      throw new CopyGenerationError("invalidResult", 502);
    return texts;
  };
  return {
    primaryTexts: variants("primaryTexts", GENERATED_TEXT_LIMIT),
    headlines: variants("headlines", GENERATED_HEADLINE_LIMIT)
  };
}
