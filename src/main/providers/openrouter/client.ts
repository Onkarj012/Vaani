import { runWithDeadline } from "@main/cancellation";
import type { ApiKeyValidationResult } from "../types";
import { validateBearerEndpoint } from "../validation";

export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
export const OPENROUTER_ATTRIBUTION_HEADERS: Record<string, string> = {
  "HTTP-Referer": "https://vaani.app",
  "X-Title": "Vaani",
};

const OPENROUTER_TIMEOUT_MS = 20_000;

export interface OpenRouterPostRequest {
  /** Path under OPENROUTER_BASE_URL, starting with "/". */
  path: string;
  apiKey: string;
  /** A JSON string or FormData. Set Content-Type in headers for JSON bodies only. */
  body: BodyInit;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  timeoutMs?: number;
}

const WARM_UP_TIMEOUT_MS = 3_000;

// Opens a connection to OpenRouter ahead of the real request, so the clip upload skips the TCP and TLS setup.
// OPTIONS, not HEAD: fetch closes the socket after a HEAD reply. Reading the empty body puts the socket back in the pool.
export function warmOpenRouterConnection(): Promise<void> {
  return fetch(`${OPENROUTER_BASE_URL}/models`, {
    method: "OPTIONS",
    headers: OPENROUTER_ATTRIBUTION_HEADERS,
    signal: AbortSignal.timeout(WARM_UP_TIMEOUT_MS),
  }).then((response) => response.arrayBuffer()).then(() => undefined, () => undefined);
}

// POSTs to OpenRouter and returns the parsed JSON reply. The timeout also covers reading the body.
export function openRouterPostJson<T>(request: OpenRouterPostRequest): Promise<T> {
  return runWithDeadline(request.signal, request.timeoutMs ?? OPENROUTER_TIMEOUT_MS, async (signal) => {
    const response = await fetch(`${OPENROUTER_BASE_URL}${request.path}`, {
      method: "POST",
      headers: { ...OPENROUTER_ATTRIBUTION_HEADERS, ...request.headers, Authorization: `Bearer ${request.apiKey}` },
      body: request.body,
      signal,
    });
    if (!response.ok) throw Object.assign(new Error(`OpenRouter API request failed with status ${response.status}.`), { status: response.status });
    return await response.json() as T;
  });
}

export const PROVISIONING_KEY_MESSAGE = "This is an OpenRouter provisioning key. It can only manage keys. Create a regular API key at openrouter.ai/keys.";

// True when GET /key says the key is a provisioning key.
function isProvisioningKeyReply(reply: unknown): boolean {
  if (typeof reply !== "object" || reply === null || !("data" in reply)) return false;
  const { data } = reply;
  return typeof data === "object" && data !== null && "is_provisioning_key" in data && data.is_provisioning_key === true;
}

// Checks a key against OpenRouter's key endpoint. The public models endpoint accepts any key, so it can't tell.
// Both OpenRouter adapters use it.
export function validateOpenRouterKey(apiKey: string): Promise<ApiKeyValidationResult> {
  return validateBearerEndpoint("OpenRouter", `${OPENROUTER_BASE_URL}/key`, apiKey, "Bearer", OPENROUTER_ATTRIBUTION_HEADERS, async (response) => {
    // A body that can't be read throws, and the validator reports a failed check rather than a valid key.
    const reply: unknown = await response.json();
    return isProvisioningKeyReply(reply) ? { valid: false, message: PROVISIONING_KEY_MESSAGE } : null;
  });
}
