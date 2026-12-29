import type { ProviderApiKey } from "@shared/types";

/** A blank redacted renderer value means "leave the saved credential alone". */
export function shouldSaveProviderKeyOnBlur(value: string): boolean {
  return value.trim().length > 0;
}

export type ProviderKeyExit = "blur" | "cancel";
export type ProviderKeyDraftDecision = "preserve" | "save";

export function decideProviderKeyDraft(value: string, exit: ProviderKeyExit): ProviderKeyDraftDecision {
  return exit === "cancel" || !shouldSaveProviderKeyOnBlur(value) ? "preserve" : "save";
}

/** True when settings returned from a key save show a stored key for the provider. */
export function providerKeySaved(providerApiKeys: readonly ProviderApiKey[] | undefined, providerId: string): boolean {
  return (providerApiKeys ?? []).some((pk) => pk.providerId === providerId && pk.hasKey === true);
}

/** True when onboarding must collect a separate key for the cleanup provider. Groq and OpenRouter share one key across both jobs. */
export function onboardingNeedsLlmKey(formattingProvider: string | undefined, transcriptionProvider: string, requiresApiKey: boolean): boolean {
  if (!requiresApiKey || !formattingProvider) return false;
  if (formattingProvider === "openrouter") return transcriptionProvider !== "openrouter";
  if (formattingProvider === "groq-llm") return transcriptionProvider !== "groq";
  return true;
}
