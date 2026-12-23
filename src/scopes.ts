import { OAUTH_SCOPES, type OAuthScope, type ToolName } from "./config.js";

// sendFeedback, enrichPerson and enrichCompany are listed only for ChatGPT and Codex
// sign-ins (chatgpt-tools.ts).
export const TOOL_SCOPES: Record<
  ToolName | "sendFeedback" | "enrichPerson" | "enrichCompany",
  OAuthScope
> = {
  status: "account:read",
  scrapeHtml: "scrape:read",
  scrapeMarkdown: "scrape:read",
  getScreenshot: "scrape:read",
  scrapeBrand: "scrape:read",
  scrapeJson: "scrape:read",
  webSearch: "scrape:read",
  sendFeedback: "scrape:read",
  enrichPerson: "scrape:read",
  enrichCompany: "scrape:read",
};

export const ALL_SCOPES: OAuthScope[] = [...OAUTH_SCOPES];

function isToolName(value: unknown): value is keyof typeof TOOL_SCOPES {
  return typeof value === "string" && Object.hasOwn(TOOL_SCOPES, value);
}

export function requiredScopesForRequest(body: unknown): OAuthScope[] {
  const messages = Array.isArray(body) ? body : [body];
  const required = new Set<OAuthScope>();
  for (const message of messages) {
    if (!message || typeof message !== "object") continue;
    const { method, params } = message as {
      method?: unknown;
      params?: { name?: unknown };
    };
    if (method !== "tools/call") continue;
    const name = params?.name;
    if (isToolName(name)) required.add(TOOL_SCOPES[name]);
  }
  return [...required];
}

export function missingScopes(
  granted: readonly string[],
  required: readonly OAuthScope[],
): OAuthScope[] {
  const held = new Set(granted);
  return required.filter((scope) => !held.has(scope));
}
