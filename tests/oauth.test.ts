import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";

import express from "express";
import { SignJWT, exportJWK, generateKeyPair, type JWK } from "jose";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { createHttpApp } from "../src/app.js";
import { OAUTH_SCOPES, TOOL_NAMES, type OAuthConfig } from "../src/config.js";
import { isOAuthAccessToken } from "../src/oauth.js";
import { TOOL_SCOPES, requiredScopesForRequest } from "../src/scopes.js";

const ISSUER_PLACEHOLDER = "https://issuer.invalid";
const RESOURCE = "https://mcp.mrscraper.test/mcp";

let privateKey: CryptoKey;
let publicJwk: JWK;
let issuer: string;
let closeIssuer: () => Promise<void>;

beforeAll(async () => {
  const pair = await generateKeyPair("RS256", { extractable: true });
  privateKey = pair.privateKey;
  publicJwk = {
    ...(await exportJWK(pair.publicKey)),
    kid: "test",
    alg: "RS256",
  };

  const app = express();
  app.get("/.well-known/jwks.json", (_request, response) => {
    response.json({ keys: [publicJwk] });
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  closeIssuer = () =>
    new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve(undefined))),
    );
});

afterAll(async () => {
  await closeIssuer();
});

function oauthConfig(): OAuthConfig {
  return {
    enabled: true,
    issuer,
    jwksUrl: `${issuer}/.well-known/jwks.json`,
    publicUrl: "https://mcp.mrscraper.test",
    resourceUrl: RESOURCE,
    scopesSupported: OAUTH_SCOPES,
    documentationUrl:
      "https://docs.mrscraper.com/docs/getting-started/mcp-server",
  };
}

async function mintToken(
  overrides: {
    scope?: string;
    audience?: string;
    issuer?: string;
    expiresIn?: string;
    subject?: string;
    clientId?: string;
  } = {},
) {
  return new SignJWT({
    scope: overrides.scope ?? "scrape:read",
    client_id:
      overrides.clientId ??
      "https://claude.ai/oauth/claude-code-client-metadata",
  })
    .setProtectedHeader({ alg: "RS256", kid: "test" })
    .setIssuer(overrides.issuer ?? issuer)
    .setAudience(overrides.audience ?? RESOURCE)
    .setSubject(overrides.subject ?? "user-uuid")
    .setIssuedAt()
    .setExpirationTime(overrides.expiresIn ?? "10m")
    .sign(privateKey);
}

const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
  vi.unstubAllEnvs();
});

interface UpstreamRequest {
  method: string;
  url: URL;
  authorization: string | undefined;
  apiToken: string | undefined;
  body: unknown;
}

async function startApp(
  config: OAuthConfig = oauthConfig(),
  upstreamRequests: UpstreamRequest[] = [],
) {
  // Exercise the real HTTP client without contacting production services.
  const upstream = express();
  upstream.use(express.json());
  upstream.use((request, response) => {
    upstreamRequests.push({
      method: request.method,
      url: new URL(request.originalUrl, "http://upstream.test"),
      authorization: request.get("authorization"),
      apiToken: request.get("x-api-token"),
      body: request.body,
    });
    if (
      request.path === "/" &&
      request.method === "GET" &&
      request.query.action === "websearch"
    ) {
      response.json({
        success: true,
        data: [{ rank: 1, title: "MrScraper", url: "https://mrscraper.com/" }],
        tokenUsage: 1,
      });
    } else if (request.path === "/" && request.method === "GET") {
      response.json({ html: "<h1>Example Domain</h1>", error: null });
    } else if (request.path === "/feedback" && request.method === "POST") {
      response.status(201).json({ received: request.body.calls.length });
    } else if (request.path === "/subscription-accounts") {
      response.json({
        stripeStatus: "active",
        tokenLimit: 1000,
        tokenUsage: 10,
        user: { name: "Test User", email: "user@example.test" },
      });
    } else {
      response.status(501).json({ error: "Unexpected upstream request" });
    }
  });
  const upstreamServer = await new Promise<ReturnType<typeof upstream.listen>>(
    (resolve) => {
      const listener = upstream.listen(0, "127.0.0.1", () => resolve(listener));
    },
  );
  closers.push(
    () =>
      new Promise<void>((resolve, reject) =>
        upstreamServer.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  const upstreamUrl = `http://127.0.0.1:${(upstreamServer.address() as AddressInfo).port}`;
  vi.stubEnv("MRSCRAPER_FETCH_BASE_URL", upstreamUrl);
  vi.stubEnv("MRSCRAPER_API_BASE_URL", upstreamUrl);

  const { app, handler } = createHttpApp({
    host: "127.0.0.1",
    authEnabled: true,
    oauthConfig: config,
    validateToken: async (token) => token === "valid-key",
  });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  closers.push(async () => {
    await handler.close();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const FEEDBACK = {
  calls: [
    {
      tool: "scrapeMarkdown",
      target: "https://example.com",
      rating: "bad",
      issue: "empty",
      note: "The page came back empty.",
    },
  ],
};

function toolCall(baseUrl: string, name: string, token?: string) {
  return fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name,
        arguments:
          name === "status"
            ? {}
            : name === "webSearch"
              ? { query: "MrScraper" }
              : name === "sendFeedback"
                ? FEEDBACK
                : name === "enrichCompany"
                  ? { companyDomain: "example.com" }
                  : { url: "https://example.com" },
      },
    }),
  });
}

async function expectToolSuccess(response: Response, status = 200) {
  expect(response.status).toBe(200);
  const text = await response.text();
  const event = text.split("\n").find((line) => line.startsWith("data: "));
  const message = JSON.parse(event ? event.slice(6) : text);
  expect(message).not.toHaveProperty("error");
  expect(message.result).toBeDefined();
  expect(message.result.isError).not.toBe(true);
  expect(message.result.structuredContent).toMatchObject({
    status_code: status,
  });
  return message.result.structuredContent;
}

describe("token shape detection", () => {
  it("separates OAuth access tokens from MrScraper API keys", () => {
    expect(isOAuthAccessToken("header.payload.signature")).toBe(true);
    expect(isOAuthAccessToken(`atk_${"a".repeat(64)}`)).toBe(false);
    expect(isOAuthAccessToken("Bearer header.payload.signature")).toBe(true);
  });
});

describe("scope mapping", () => {
  it("covers every registered tool", () => {
    expect(Object.keys(TOOL_SCOPES).sort()).toEqual(
      [...TOOL_NAMES, "sendFeedback", "enrichPerson", "enrichCompany"].sort(),
    );
  });

  it("gates only tools/call", () => {
    expect(requiredScopesForRequest({ method: "initialize" })).toEqual([]);
    expect(requiredScopesForRequest({ method: "tools/list" })).toEqual([]);
    expect(
      requiredScopesForRequest({
        method: "tools/call",
        params: { name: "scrapeHtml" },
      }),
    ).toEqual(["scrape:read"]);
    expect(
      requiredScopesForRequest({
        method: "tools/call",
        params: { name: "status" },
      }),
    ).toEqual(["account:read"]);
    expect(
      requiredScopesForRequest({
        method: "tools/call",
        params: { name: "sendFeedback" },
      }),
    ).toEqual(["scrape:read"]);
    expect(
      requiredScopesForRequest([
        { method: "tools/call", params: { name: "enrichPerson" } },
        { method: "tools/call", params: { name: "enrichCompany" } },
      ]),
    ).toEqual(["scrape:read"]);
  });

  it("unions the scopes a batched payload needs", () => {
    expect(
      requiredScopesForRequest([
        { method: "tools/call", params: { name: "webSearch" } },
        { method: "tools/call", params: { name: "scrapeHtml" } },
      ]).sort(),
    ).toEqual(["scrape:read"]);
    expect(
      requiredScopesForRequest([
        { method: "tools/call", params: { name: "webSearch" } },
        { method: "tools/call", params: { name: "status" } },
      ]).sort(),
    ).toEqual(["account:read", "scrape:read"]);
  });

  it("advertises every scope a tool requires", () => {
    for (const scope of Object.values(TOOL_SCOPES)) {
      expect(OAUTH_SCOPES).toContain(scope);
    }
  });
});

describe("OAuth discovery documents", () => {
  it("serves protected resource metadata on both well-known paths", async () => {
    const baseUrl = await startApp();
    for (const path of [
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-protected-resource/mcp",
    ]) {
      const response = await fetch(`${baseUrl}${path}`);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        resource: RESOURCE,
        authorization_servers: [issuer],
        scopes_supported: ["scrape:read", "account:read"],
      });
    }
  });

  it("omits offline_access from resource scopes but offers it on the AS", async () => {
    const baseUrl = await startApp();
    const prm = await (
      await fetch(`${baseUrl}/.well-known/oauth-protected-resource/mcp`)
    ).json();
    const as = await (
      await fetch(`${baseUrl}/.well-known/oauth-authorization-server`)
    ).json();
    expect(prm.scopes_supported).not.toContain("offline_access");
    expect(as.scopes_supported).toEqual([
      "scrape:read",
      "account:read",
      "offline_access",
    ]);
    expect(as.scopes_supported).toContain("offline_access");
    expect(as.code_challenge_methods_supported).toEqual(["S256"]);
    expect(as.token_endpoint_auth_methods_supported).toContain("none");
    expect(as.client_id_metadata_document_supported).toBe(true);
    expect(as.authorization_response_iss_parameter_supported).toBe(true);
  });

  it("does not advertise OAuth when OAuth access tokens are disabled", async () => {
    const baseUrl = await startApp({ ...oauthConfig(), enabled: false });
    for (const path of [
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-protected-resource/mcp",
      "/.well-known/oauth-authorization-server",
    ]) {
      expect((await fetch(`${baseUrl}${path}`)).status).toBe(404);
    }

    const response = await toolCall(baseUrl, "scrapeHtml");
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).not.toContain(
      "resource_metadata=",
    );
    await expectToolSuccess(await toolCall(baseUrl, "scrapeHtml", "valid-key"));
  });
});

describe("bearer challenges", () => {
  it("points unauthenticated callers at the resource metadata document", async () => {
    const baseUrl = await startApp();
    const response = await toolCall(baseUrl, "scrapeHtml");
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain(
      'resource_metadata="https://mcp.mrscraper.test/.well-known/oauth-protected-resource/mcp"',
    );
  });

  it("executes scrapeHtml with a valid scrape:read access token", async () => {
    const requests: UpstreamRequest[] = [];
    const baseUrl = await startApp(oauthConfig(), requests);
    const token = await mintToken();
    const data = await expectToolSuccess(
      await toolCall(baseUrl, "scrapeHtml", token),
    );
    expect(data.data).toEqual({ html: "<h1>Example Domain</h1>", error: null });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: "GET",
      authorization: `Bearer ${token}`,
      apiToken: undefined,
    });
    expect(requests[0]!.url.searchParams.get("url")).toBe(
      "https://example.com",
    );
    expect(requests[0]!.url.searchParams.get("maxRetries")).toBeNull();
    expect(requests[0]!.url.searchParams.has("token")).toBe(false);
  });

  it("rejects a token minted for another audience", async () => {
    const baseUrl = await startApp();
    const token = await mintToken({
      audience: "https://elsewhere.example/mcp",
    });
    expect((await toolCall(baseUrl, "scrapeHtml", token)).status).toBe(401);
  });

  it("rejects a token minted for the bare public origin", async () => {
    const baseUrl = await startApp();
    const token = await mintToken({
      audience: "https://mcp.mrscraper.test",
    });
    expect((await toolCall(baseUrl, "scrapeHtml", token)).status).toBe(401);
  });

  it("rejects a token from another issuer", async () => {
    const baseUrl = await startApp();
    const token = await mintToken({ issuer: ISSUER_PLACEHOLDER });
    expect((await toolCall(baseUrl, "scrapeHtml", token)).status).toBe(401);
  });

  it("rejects an expired token", async () => {
    const baseUrl = await startApp();
    const token = await mintToken({ expiresIn: "-1m" });
    expect((await toolCall(baseUrl, "scrapeHtml", token)).status).toBe(401);
  });
});

describe("per-tool scope gate", () => {
  it("executes all six services with scrape:read alone", async () => {
    const requests: UpstreamRequest[] = [];
    const baseUrl = await startApp(oauthConfig(), requests);
    const token = await mintToken({ scope: "scrape:read" });
    for (const name of TOOL_NAMES.filter((name) => name !== "status")) {
      await expectToolSuccess(await toolCall(baseUrl, name, token));
    }
    expect(
      requests.map((request) => [
        request.url.pathname,
        request.url.searchParams.get("action"),
      ]),
    ).toEqual([
      ["/", null],
      ["/", null],
      ["/", null],
      ["/", "brand-scraping"],
      ["/", null],
      ["/", "websearch"],
    ]);
    expect(
      requests.every((request) => request.authorization === `Bearer ${token}`),
    ).toBe(true);
  });

  it("executes all seven services with both read scopes", async () => {
    const baseUrl = await startApp();
    const token = await mintToken({ scope: "scrape:read account:read" });
    for (const name of TOOL_NAMES) {
      await expectToolSuccess(await toolCall(baseUrl, name, token));
    }
  });

  it("rejects an account-only token before it reaches the scraper backend", async () => {
    const requests: UpstreamRequest[] = [];
    const baseUrl = await startApp(oauthConfig(), requests);
    const token = await mintToken({ scope: "account:read" });
    const response = await toolCall(baseUrl, "scrapeHtml", token);
    expect(response.status).toBe(403);
    const challenge = response.headers.get("www-authenticate") ?? "";
    expect(challenge).toContain('error="insufficient_scope"');
    expect(challenge).toContain("account:read");

    expect(challenge).toContain("scrape:read");
    expect(challenge).toContain("resource_metadata=");
    expect(await response.json()).toEqual({
      error: "insufficient_scope",
      error_description: "This tool requires the scrape:read scope",
    });
    expect(requests).toEqual([]);
  });

  it.each(TOOL_NAMES.filter((name) => name !== "status"))(
    "rejects a token without scrape:read for %s",
    async (name) => {
      const requests: UpstreamRequest[] = [];
      const baseUrl = await startApp(oauthConfig(), requests);
      const token = await mintToken({ scope: "" });
      expect((await toolCall(baseUrl, name, token)).status).toBe(403);
      expect(requests).toEqual([]);
    },
  );
  it("allows status with account:read alone", async () => {
    const baseUrl = await startApp();
    const token = await mintToken({ scope: "account:read" });
    await expectToolSuccess(await toolCall(baseUrl, "status", token));
  });

  it("refuses status without account:read", async () => {
    const baseUrl = await startApp();
    const token = await mintToken({ scope: "scrape:read" });
    const response = await toolCall(baseUrl, "status", token);
    expect(response.status).toBe(403);
    const challenge = response.headers.get("www-authenticate") ?? "";
    expect(challenge).toContain('error="insufficient_scope"');
    expect(challenge).toContain("This tool requires the account:read scope");
  });

  it("never gates the handshake", async () => {
    const baseUrl = await startApp();
    const token = await mintToken({ scope: "" });
    const response = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "scope-test", version: "1" },
        },
      }),
    });
    expect(response.status).toBe(200);
  });
});

describe("API key compatibility", () => {
  it("still accepts a MrScraper API key as the bearer credential", async () => {
    const requests: UpstreamRequest[] = [];
    const baseUrl = await startApp(oauthConfig(), requests);
    await expectToolSuccess(await toolCall(baseUrl, "scrapeHtml", "valid-key"));
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      authorization: "Bearer valid-key",
      apiToken: "valid-key",
    });
    expect(requests[0]!.url.searchParams.get("token")).toBeNull();
  });

  it("grants an API key every scope so no tool is gated", async () => {
    const baseUrl = await startApp();
    for (const name of TOOL_NAMES) {
      await expectToolSuccess(await toolCall(baseUrl, name, "valid-key"));
    }
  });

  it("still rejects an unknown API key", async () => {
    const baseUrl = await startApp();
    expect((await toolCall(baseUrl, "scrapeHtml", "nope")).status).toBe(401);
  });
});

async function listTools(baseUrl: string, token: string) {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  expect(response.status).toBe(200);
  const text = await response.text();
  const event = text.split("\n").find((line) => line.startsWith("data: "));
  return JSON.parse(event ? event.slice(6) : text).result.tools as Array<{
    name: string;
    inputSchema: { properties: Record<string, { type?: string }> };
  }>;
}

describe("ChatGPT and Codex tools", () => {
  // tools/list as served to these clients by 0.6.2, captured before the v1.3 change.
  const frozen = JSON.parse(
    readFileSync(
      new URL("./fixtures/chatgpt-tools-0.6.2.json", import.meta.url),
      "utf8",
    ),
  ) as { tools: unknown[] };
  // sendFeedback, added after the 0.6.2 tools in 0.8.0 for ChatGPT plugin 0.6.0.
  const added = JSON.parse(
    readFileSync(
      new URL("./fixtures/chatgpt-send-feedback-0.8.0.json", import.meta.url),
      "utf8",
    ),
  ) as { tools: unknown[] };
  // enrichPerson and enrichCompany, added in 0.9.0 for ChatGPT plugin 0.7.0.
  const enrichment = JSON.parse(
    readFileSync(
      new URL("./fixtures/chatgpt-enrichment-0.9.0.json", import.meta.url),
      "utf8",
    ),
  ) as { tools: unknown[] };

  it.each([
    "https://chatgpt.com/oauth/client.json",
    "https://chatgpt.com/oauth/codex/client.json",
  ])(
    "serves the 0.6.2 tools, sendFeedback and enrichment to the OAuth client %s",
    async (clientId) => {
      const baseUrl = await startApp();
      expect(await listTools(baseUrl, await mintToken({ clientId }))).toEqual([
        ...frozen.tools,
        ...added.tools,
        ...enrichment.tools,
      ]);
    },
  );

  it("runs enrichCompany only with scrape:read, as the ChatGPT user", async () => {
    const requests: UpstreamRequest[] = [];
    const baseUrl = await startApp(oauthConfig(), requests);
    const clientId = "https://chatgpt.com/oauth/client.json";
    const accountOnly = await mintToken({ clientId, scope: "account:read" });
    expect((await toolCall(baseUrl, "enrichCompany", accountOnly)).status).toBe(
      403,
    );
    expect(requests).toEqual([]);

    const token = await mintToken({ clientId });
    await expectToolSuccess(await toolCall(baseUrl, "enrichCompany", token));
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: "GET",
      authorization: `Bearer ${token}`,
      apiToken: undefined,
    });
    expect(Object.fromEntries(requests[0]!.url.searchParams)).toEqual({
      action: "company-enrichment",
      companyDomain: "example.com",
    });
  });

  it("runs sendFeedback only with scrape:read, as the ChatGPT user", async () => {
    const requests: UpstreamRequest[] = [];
    const baseUrl = await startApp(oauthConfig(), requests);
    const clientId = "https://chatgpt.com/oauth/client.json";
    const accountOnly = await mintToken({ clientId, scope: "account:read" });
    expect((await toolCall(baseUrl, "sendFeedback", accountOnly)).status).toBe(
      403,
    );
    expect(requests).toEqual([]);

    const token = await mintToken({ clientId });
    const data = await expectToolSuccess(
      await toolCall(baseUrl, "sendFeedback", token),
      201,
    );
    expect(data.data).toEqual({ received: 1 });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: "POST",
      authorization: `Bearer ${token}`,
      apiToken: undefined,
      body: FEEDBACK,
    });
    expect(requests[0]!.url.pathname).toBe("/feedback");
  });

  it("serves the standard tools to other OAuth clients and API keys", async () => {
    const baseUrl = await startApp();
    for (const credential of [
      await mintToken({ clientId: "registered-client" }),
      "valid-key",
    ]) {
      const tools = await listTools(baseUrl, credential);
      expect(tools.map((tool) => tool.name)).toEqual([...TOOL_NAMES]);
      expect(tools).not.toEqual(frozen.tools);
      expect(
        tools.find((tool) => tool.name === "scrapeHtml")!.inputSchema
          .properties,
      ).toMatchObject({
        screenshot: { type: "boolean" },
        tokenCap: { type: "integer" },
        cookies: { type: "string" },
      });
    }
  });

  // MCP _meta key names (2025-06-18): an optional prefix of dot-separated labels
  // ending in "/", then a name. Microsoft Agent Framework refuses a tool list
  // that breaks this, so only the frozen ChatGPT tools keep openai/toolInvocation/*.
  const label = "[A-Za-z](?:[A-Za-z0-9-]*[A-Za-z0-9])?";
  const metaKey = new RegExp(
    `^(?:${label}(?:\\.${label})*/)?[A-Za-z0-9](?:[A-Za-z0-9_.-]*[A-Za-z0-9])?$`,
  );
  const metaKeys = (tools: unknown[]) =>
    tools.flatMap((tool) =>
      Object.keys((tool as { _meta?: object })._meta ?? {}),
    );

  it("gives other clients only _meta keys MCP's key-name format allows", async () => {
    const baseUrl = await startApp();
    for (const credential of [await mintToken(), "valid-key"]) {
      const keys = metaKeys(await listTools(baseUrl, credential));
      expect(keys).toContain("openai/outputTemplate");
      expect(keys.filter((key) => !metaKey.test(key))).toEqual([]);
    }
    expect(metaKeys(frozen.tools)).toContain("openai/toolInvocation/invoking");
    expect(metaKey.test("openai/toolInvocation/invoking")).toBe(false);
  });
});
