import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { describe, expect, it, vi } from "vitest";
import { TOOL_NAMES } from "../src/config.js";
import { createMrscraperServer } from "../src/server.js";
import {
  scrapeHtmlInputSchema,
  scrapeJsonInputSchema,
  getScreenshotInputSchema,
  webSearchInputSchema,
} from "../src/tools.js";

async function connect(fetchFn: typeof fetch, clientId?: string) {
  const server = createMrscraperServer(
    {
      era: "legacy",
      ...(clientId && { authInfo: { token: "t", clientId, scopes: [] } }),
    },
    { resolveToken: () => "test-token", fetchFn },
  );
  const client = new Client({ name: "tools-test", version: "1" });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.connect(st);
  await client.connect(ct);
  return { client, server };
}
const fake = () =>
  vi.fn(async () =>
    Response.json({
      data: {
        tokenLimit: 100,
        tokenUsage: 20,
        user: { name: "User" },
        latestApiToken: "secret",
      },
    }),
  ) as unknown as typeof fetch;
const pageToolNames = [
  "scrapeHtml",
  "scrapeMarkdown",
  "getScreenshot",
  "scrapeJson",
] as const;

// The documented inputs per tool, in order, and the ones with a default the server sends.
const inputs: Record<(typeof TOOL_NAMES)[number], string[]> = {
  status: [],
  scrapeHtml: [
    "url",
    "browserRendering",
    "timeout",
    "warmStart",
    "blockResources",
    "waitForSelector",
    "geoCode",
    "maxAge",
    "maxRetries",
    "screenshot",
    "tokenCap",
    "cookies",
  ],
  scrapeMarkdown: [
    "url",
    "browserRendering",
    "timeout",
    "warmStart",
    "blockResources",
    "waitForSelector",
    "geoCode",
    "maxAge",
    "maxRetries",
    "tokenCap",
    "cookies",
  ],
  getScreenshot: [
    "url",
    "screenshot",
    "timeout",
    "waitForSelector",
    "geoCode",
    "maxAge",
    "maxRetries",
    "tokenCap",
    "cookies",
  ],
  scrapeBrand: ["url"],
  scrapeJson: [
    "url",
    "prompt",
    "html",
    "browserRendering",
    "timeout",
    "warmStart",
    "blockResources",
    "waitForSelector",
    "geoCode",
    "maxAge",
    "maxRetries",
    "screenshot",
    "tokenCap",
  ],
  webSearch: ["query", "country", "numResults"],
};
const loadingDefaults = {
  timeout: 300,
  warmStart: false,
  blockResources: false,
};
const defaults: Record<string, Record<string, unknown>> = {
  scrapeHtml: { ...loadingDefaults, maxAge: 0, screenshot: false },
  scrapeMarkdown: { ...loadingDefaults, maxAge: 0 },
  getScreenshot: { screenshot: "full", timeout: 300, maxAge: 0 },
  scrapeJson: {
    prompt: "Extract all data as complete as possible.",
    html: true,
    ...loadingDefaults,
    maxAge: 0,
    screenshot: false,
  },
  webSearch: { numResults: 10 },
};

describe("MCP seven-service surface", () => {
  it("lists the seven tools with the documented inputs and hints", async () => {
    const { client, server } = await connect(fake());
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual([...TOOL_NAMES]);
      for (const tool of tools) {
        const name = tool.name as (typeof TOOL_NAMES)[number];
        const properties = tool.inputSchema.properties ?? {};
        expect(Object.keys(properties), name).toEqual(inputs[name]);
        const sentByDefault = Object.fromEntries(
          Object.entries(properties).flatMap(([key, field]) =>
            field && typeof field === "object" && "default" in field
              ? [[key, field.default]]
              : [],
          ),
        );
        expect(sentByDefault, name).toEqual(defaults[name] ?? {});
        // The page tools always save the result to the Result tab.
        expect(tool.annotations).toMatchObject({
          readOnlyHint: !(pageToolNames as readonly string[]).includes(name),
          destructiveHint: false,
          openWorldHint: name !== "status",
        });
        expect(tool.outputSchema).toBeDefined();
      }
    } finally {
      await client.close();
      await server.close();
    }
  });
  it.each(pageToolNames)(
    "sends the defaults and nothing unset for a bare %s call",
    async (name) => {
      const fetchFn = fake();
      const { client, server } = await connect(fetchFn);
      try {
        const result = await client.callTool({
          name,
          arguments: { url: "https://example.com" },
        });
        expect(result.isError).not.toBe(true);
        const [url] = vi.mocked(fetchFn).mock.calls[0]!;
        const params = Object.fromEntries(new URL(String(url)).searchParams);
        expect(params).toMatchObject({
          timeout: "300",
          maxAge: "0",
          saveResult: "true",
        });
        for (const unset of [
          "waitForSelector",
          "geoCode",
          "maxRetries",
          "tokenCap",
          "cookies",
        ])
          expect(params, unset).not.toHaveProperty(unset);
        if (name !== "getScreenshot")
          expect(params).not.toHaveProperty("browserRendering");
      } finally {
        await client.close();
        await server.close();
      }
    },
  );
  it.each(pageToolNames)(
    "rejects inputs outside the docs on %s before calling upstream",
    async (name) => {
      const fetchFn = fake();
      const { client, server } = await connect(fetchFn);
      try {
        for (const [input, value] of [
          ["super", true],
          ["proxy", "http://user:pass@proxy.example:8080"],
          ["proxyCountry", "de"],
          ["waitUntil", "load"],
          ["returnCookie", true],
          ["saveResult", false],
          ["action", "brand-scraping"],
          ...(name === "scrapeJson" ? [["cookies", "a=b"] as const] : []),
        ] as const) {
          const refused = await client.callTool({
            name,
            arguments: { url: "https://example.com", [input]: value },
          });
          expect(refused.isError, input).toBe(true);
        }
        expect(fetchFn).not.toHaveBeenCalled();
      } finally {
        await client.close();
        await server.close();
      }
    },
  );
  it.each(["scrapeHtml", "scrapeMarkdown", "scrapeJson"])(
    "forwards warmStart and browserRendering false instead of dropping it for %s",
    async (name) => {
      const fetchFn = fake();
      const { client, server } = await connect(fetchFn);
      try {
        for (const value of [false, true]) {
          const result = await client.callTool({
            name,
            arguments: {
              url: "https://example.com",
              warmStart: value,
              browserRendering: value,
            },
          });
          expect(result.isError).not.toBe(true);
          const [url] = vi.mocked(fetchFn).mock.calls.at(-1)!;
          const params = new URL(String(url)).searchParams;
          expect(params.get("warmStart")).toBe(String(value));
          expect(params.get("browserRendering")).toBe(String(value));
        }
        const invalid = await client.callTool({
          name,
          arguments: { url: "https://example.com", warmStart: "true" },
        });
        expect(invalid.isError).toBe(true);
        expect(fetchFn).toHaveBeenCalledTimes(2);
      } finally {
        await client.close();
        await server.close();
      }
    },
  );
  it.each(["warmStart", "blockResources", "browserRendering", "html"])(
    "rejects %s on getScreenshot",
    async (input) => {
      const fetchFn = fake();
      const { client, server } = await connect(fetchFn);
      try {
        const result = await client.callTool({
          name: "getScreenshot",
          arguments: { url: "https://example.com", [input]: true },
        });
        expect(result.isError).toBe(true);
        expect(fetchFn).not.toHaveBeenCalled();
      } finally {
        await client.close();
        await server.close();
      }
    },
  );
  it.each(TOOL_NAMES)("calls %s with structured content", async (name) => {
    const { client, server } = await connect(fake());
    try {
      const result = await client.callTool({
        name,
        arguments:
          name === "status"
            ? {}
            : name === "webSearch"
              ? { query: "web scraping" }
              : { url: "https://example.com" },
      });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({ status_code: 200 });
      expect(result.content).toEqual([
        {
          type: "text",
          text: JSON.stringify(result.structuredContent, null, 2),
        },
      ]);
      if (name === "status") {
        expect(result.structuredContent).toEqual({
          status_code: 200,
          data: {
            data: {
              tokenLimit: 100,
              tokenUsage: 20,
              user: { name: "User" },
              latestApiToken: "secret",
            },
          },
          headers: expect.any(Object),
        });
        expect(result.structuredContent).not.toHaveProperty("kind");
      } else {
        expect(JSON.stringify(result)).not.toContain('"secret"');
      }
    } finally {
      await client.close();
      await server.close();
    }
  });
  it.each([
    { data: [{ tokenUsage: 1 }, { tokenUsage: 2 }], meta: { total: 2 } },
    { data: null, message: "No account" },
    null,
    [],
  ])("preserves the raw status body %j", async (body) => {
    const fetchFn = vi.fn(async () =>
      Response.json(body),
    ) as unknown as typeof fetch;
    const { client, server } = await connect(fetchFn);
    try {
      const result = await client.callTool({ name: "status", arguments: {} });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toEqual({
        status_code: 200,
        data: body,
        headers: expect.any(Object),
      });
    } finally {
      await client.close();
      await server.close();
    }
  });
  it("flags HTTP errors and strips credentials", async () => {
    const fetchFn = vi.fn(async () =>
      Response.json(
        { message: "Limit reached" },
        {
          status: 429,
          headers: { "set-cookie": "secret", "x-api-token": "secret" },
        },
      ),
    ) as unknown as typeof fetch;
    const { client, server } = await connect(fetchFn);
    try {
      const result = await client.callTool({
        name: "scrapeHtml",
        arguments: { url: "https://example.com" },
      });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        status_code: 429,
        headers: {},
      });
      expect(JSON.stringify(result)).not.toContain("secret");
    } finally {
      await client.close();
      await server.close();
    }
  });
  it("rejects scrapeBrand inputs other than url", async () => {
    const fetchFn = fake();
    const { client, server } = await connect(fetchFn);
    try {
      for (const input of ["geoCode", "timeout", "warmStart"]) {
        const result = await client.callTool({
          name: "scrapeBrand",
          arguments: {
            url: "https://example.com",
            [input]:
              input === "timeout" ? 60 : input === "geoCode" ? "us" : true,
          },
        });
        expect(result.isError, input).toBe(true);
      }
      expect(fetchFn).not.toHaveBeenCalled();
    } finally {
      await client.close();
      await server.close();
    }
  });
});

describe("input validation", () => {
  it.each([
    { url: "file:///tmp/a" },
    { url: "https://example.com", timeout: 0 },
    { url: "https://example.com", timeout: 331 },
    { url: "https://example.com", maxRetries: -1 },
    { url: "https://example.com", maxAge: -1 },
    { url: "https://example.com", maxAge: 604800001 },
    { url: "https://example.com", geoCode: "usa" },
    { url: "https://example.com", waitForSelector: "x".repeat(501) },
    { url: "https://example.com", screenshot: "full" },
    { url: "https://example.com", tokenCap: -1 },
    { url: "https://example.com", tokenCap: 1.5 },
    { url: "https://example.com", cookies: "" },
    { url: "https://example.com", cookies: " " },
  ])("rejects invalid page input %j", (input) =>
    expect(() => scrapeHtmlInputSchema.parse(input)).toThrow(),
  );
  it("accepts tokenCap 0, cookies and a boolean screenshot", () =>
    expect(
      scrapeHtmlInputSchema.parse({
        url: "https://example.com",
        screenshot: true,
        tokenCap: 0,
        cookies: "a=b",
      }),
    ).toMatchObject({ screenshot: true, tokenCap: 0, cookies: "a=b" }));
  it("rejects invalid screenshot and JSON controls", () => {
    for (const screenshot of [true, "1280x800-301", "99x800"])
      expect(() =>
        getScreenshotInputSchema.parse({
          url: "https://example.com",
          screenshot,
        }),
      ).toThrow();
    expect(
      getScreenshotInputSchema.parse({
        url: "https://example.com",
        screenshot: "1920x1080-75",
      }).screenshot,
    ).toBe("1920x1080-75");
    expect(() =>
      scrapeJsonInputSchema.parse({ url: "https://example.com", prompt: " " }),
    ).toThrow();
    expect(() =>
      scrapeJsonInputSchema.parse({
        url: "https://example.com",
        screenshot: "full",
      }),
    ).toThrow();
  });
  it.each([
    { query: " " },
    { query: "a".repeat(1001) },
    { query: "ok", country: "usa" },
    { query: "ok", numResults: 9 },
    { query: "ok", numResults: 101 },
    { query: "ok", numResults: 10.5 },
    { query: "ok", timeout: 120 },
  ])("rejects invalid search input %j", (input) =>
    expect(() => webSearchInputSchema.parse(input)).toThrow(),
  );
});

it("counts Unicode query characters like the CLI", () => {
  expect(() =>
    webSearchInputSchema.parse({ query: "😀".repeat(1000) }),
  ).not.toThrow();
  expect(() =>
    webSearchInputSchema.parse({ query: "😀".repeat(1001) }),
  ).toThrow();
});

describe("ChatGPT and Codex sign-ins", () => {
  const clientId = "https://chatgpt.com/oauth/client.json";
  const page = "https://example.com";
  it("send their 0.6.2 inputs through the standard requests", async () => {
    const fetchFn = fake();
    const { client, server } = await connect(fetchFn, clientId);
    try {
      for (const [name, args] of [
        ["scrapeHtml", { url: page, screenshot: "top" }],
        ["scrapeHtml", { url: page }],
        ["scrapeJson", { url: page }],
        ["webSearch", { query: "web scraping" }],
      ] as const) {
        const result = await client.callTool({ name, arguments: args });
        expect(result.isError, name).not.toBe(true);
      }
      const loaded = [
        ["timeout", "300"],
        ["warmStart", "false"],
        ["blockResources", "false"],
        ["saveResult", "true"],
        ["maxAge", "0"],
      ];
      expect(
        vi
          .mocked(fetchFn)
          .mock.calls.map(([url]) => [...new URL(String(url)).searchParams]),
      ).toEqual([
        [
          ["url", page],
          ["html", "true"],
          ["markdown", "false"],
          ["browserRendering", "true"],
          ...loaded,
          ["screenshot", "top"],
        ],
        [
          ["url", page],
          ["html", "true"],
          ["markdown", "false"],
          ...loaded,
          ["screenshot", "false"],
        ],
        [
          ["url", page],
          ["prompt", "Extract all data as complete as possible."],
          ["agent", "general"],
          ["html", "true"],
          ...loaded,
          ["screenshot", "false"],
        ],
        [
          ["action", "websearch"],
          ["query", "web scraping"],
          ["numResults", "10"],
        ],
      ]);
    } finally {
      await client.close();
      await server.close();
    }
  });
  it("have no tokenCap, cookies or boolean scrapeHtml screenshot", async () => {
    const fetchFn = fake();
    const { client, server } = await connect(fetchFn, clientId);
    try {
      for (const extra of [
        { tokenCap: 10 },
        { cookies: "a=b" },
        { screenshot: true },
      ]) {
        const refused = await client.callTool({
          name: "scrapeHtml",
          arguments: { url: page, ...extra },
        });
        expect(refused.isError, JSON.stringify(extra)).toBe(true);
      }
      expect(fetchFn).not.toHaveBeenCalled();
    } finally {
      await client.close();
      await server.close();
    }
  });
  it("get server instructions that name every tool", async () => {
    const { client, server } = await connect(fake(), clientId);
    try {
      const { tools } = await client.listTools();
      const names = [
        ...TOOL_NAMES,
        "sendFeedback",
        "enrichPerson",
        "enrichCompany",
      ];
      expect(tools.map((tool) => tool.name)).toEqual(names);
      for (const name of names) {
        expect(client.getInstructions()).toContain(`\`${name}\``);
      }
    } finally {
      await client.close();
      await server.close();
    }
  });
  it("send enrichment lookups to their gateway actions", async () => {
    const fetchFn = fake();
    const { client, server } = await connect(fetchFn, clientId);
    try {
      for (const [name, args] of [
        ["enrichPerson", { linkedinUrl: "https://www.linkedin.com/in/jane/" }],
        [
          "enrichPerson",
          {
            fullName: " Jane Doe ",
            companyDomain: "acme.test",
            enrichment: "phone",
          },
        ],
        [
          "enrichCompany",
          { companyDomain: " acme.test ", linkedinSlug: "acme" },
        ],
      ] as const) {
        const result = await client.callTool({ name, arguments: args });
        expect(result.isError, name).not.toBe(true);
      }
      expect(
        vi
          .mocked(fetchFn)
          .mock.calls.map(([url]) => [...new URL(String(url)).searchParams]),
      ).toEqual([
        [
          ["action", "people-enrichment"],
          ["linkedinUrl", "https://www.linkedin.com/in/jane/"],
          ["enrichment", "email"],
        ],
        [
          ["action", "people-enrichment"],
          ["fullName", "Jane Doe"],
          ["companyDomain", "acme.test"],
          ["enrichment", "phone"],
        ],
        [
          ["action", "company-enrichment"],
          ["companyDomain", "acme.test"],
          ["linkedinSlug", "acme"],
        ],
      ]);
    } finally {
      await client.close();
      await server.close();
    }
  });
  it("refuse enrichment lookups without a usable identifier before calling upstream", async () => {
    const fetchFn = fake();
    const { client, server } = await connect(fetchFn, clientId);
    try {
      for (const [label, name, args] of [
        ["no person identifier", "enrichPerson", {}],
        ["a name without a company", "enrichPerson", { fullName: "Jane Doe" }],
        ["a company without a name", "enrichPerson", { company: "Acme" }],
        ["a malformed email", "enrichPerson", { email: "jane" }],
        [
          "a LinkedIn URL without protocol",
          "enrichPerson",
          { linkedinUrl: "linkedin.com/in/jane" },
        ],
        [
          "an unknown level",
          "enrichPerson",
          { email: "jane@acme.test", enrichment: "all" },
        ],
        [
          "an unknown person field",
          "enrichPerson",
          { email: "jane@acme.test", phone: "1" },
        ],
        ["no company identifier", "enrichCompany", {}],
        ["a blank company name", "enrichCompany", { companyName: " " }],
        [
          "an unknown company field",
          "enrichCompany",
          { url: "https://acme.test" },
        ],
      ] as const) {
        const refused = await client.callTool({ name, arguments: args });
        expect(refused.isError, label).toBe(true);
      }
      expect(fetchFn).not.toHaveBeenCalled();
    } finally {
      await client.close();
      await server.close();
    }
  });
  it("send trimmed feedback and get the response envelope", async () => {
    const fetchFn = vi.fn(async () =>
      Response.json({ received: 2 }, { status: 201 }),
    ) as unknown as typeof fetch;
    const { client, server } = await connect(fetchFn, clientId);
    const bad = {
      tool: "scrapeMarkdown",
      target: page,
      rating: "bad",
      issue: "wrong_content",
      note: "Same products as page 1.",
    };
    const good = { tool: "webSearch", target: "web scraping", rating: "good" };
    try {
      const result = await client.callTool({
        name: "sendFeedback",
        arguments: {
          calls: [{ ...bad, target: ` ${page} `, note: ` ${bad.note} ` }, good],
        },
      });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toEqual({
        status_code: 201,
        data: { received: 2 },
        headers: expect.any(Object),
      });
      const [, init] = vi.mocked(fetchFn).mock.calls[0]!;
      expect(init?.method).toBe("POST");
      expect(JSON.parse(String(init?.body))).toEqual({ calls: [bad, good] });
    } finally {
      await client.close();
      await server.close();
    }
  });
  it("refuse feedback outside the endpoint's rules before calling upstream", async () => {
    const fetchFn = fake();
    const { client, server } = await connect(fetchFn, clientId);
    const good = { tool: "scrapeMarkdown", target: page, rating: "good" };
    try {
      for (const [label, args] of [
        ["no calls", { calls: [] }],
        ["six calls", { calls: Array(6).fill(good) }],
        [
          "partial without an issue",
          { calls: [{ ...good, rating: "partial" }] },
        ],
        ["bad without an issue", { calls: [{ ...good, rating: "bad" }] }],
        ["a long note", { calls: [{ ...good, note: "a".repeat(501) }] }],
        ["a blank target", { calls: [{ ...good, target: " " }] }],
        ["a long target", { calls: [{ ...good, target: "a".repeat(2049) }] }],
        ["status as the tool", { calls: [{ ...good, tool: "status" }] }],
        ["an unknown issue", { calls: [{ ...good, issue: "broken" }] }],
        ["an unknown field", { calls: [{ ...good, page: "<html>" }] }],
        ["an unknown argument", { calls: [good], conversation: "hi" }],
      ] as const) {
        const refused = await client.callTool({
          name: "sendFeedback",
          arguments: args,
        });
        expect(refused.isError, label).toBe(true);
      }
      expect(fetchFn).not.toHaveBeenCalled();
      const limits = {
        ...good,
        target: "a".repeat(2048),
        rating: "partial",
        issue: "slow",
        note: "a".repeat(500),
      };
      const accepted = await client.callTool({
        name: "sendFeedback",
        arguments: { calls: [...Array(4).fill(good), limits] },
      });
      expect(accepted.isError).not.toBe(true);
      expect(fetchFn).toHaveBeenCalledOnce();
    } finally {
      await client.close();
      await server.close();
    }
  });
});

describe("Claude sign-ins", () => {
  const page = "https://example.com";
  it.each([
    "https://claude.ai/oauth/mcp-oauth-client-metadata",
    "https://claude.ai/oauth/claude-code-client-metadata",
  ])(
    "get no cookies, warmStart or blocked-page fallback (%s)",
    async (clientId) => {
      const fetchFn = fake();
      const { client, server } = await connect(fetchFn, clientId);
      try {
        const { tools } = await client.listTools();
        expect(tools.map((tool) => tool.name)).toEqual([...TOOL_NAMES]);
        expect(JSON.stringify(tools)).not.toMatch(
          /cookies|warmStart|if blocked/,
        );
        for (const [name, extra] of [
          ["scrapeHtml", { cookies: "a=b" }],
          ["scrapeMarkdown", { warmStart: true }],
          ["getScreenshot", { cookies: "a=b" }],
          ["scrapeJson", { warmStart: true }],
        ] as const) {
          const refused = await client.callTool({
            name,
            arguments: { url: page, ...extra },
          });
          expect(refused.isError, name).toBe(true);
        }
        expect(fetchFn).not.toHaveBeenCalled();
        const result = await client.callTool({
          name: "scrapeHtml",
          arguments: { url: page },
        });
        expect(result.isError).not.toBe(true);
        expect(fetchFn).toHaveBeenCalledOnce();
      } finally {
        await client.close();
        await server.close();
      }
    },
  );
});
