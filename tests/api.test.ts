import { describe, expect, it, vi } from "vitest";

import {
  scrapeHtml,
  scrapeMarkdown,
  getScreenshot,
  scrapeBrand,
  scrapeJson,
  webSearch,
  getSubscriptionAccountApi,
  sendFeedback,
  enrichPerson,
  enrichCompany,
  type RequestOptions,
} from "../src/api.js";
import {
  redactSensitiveString,
  request,
  sanitizeResponseData,
} from "../src/http.js";

function mockFetch(
  implementation: (url: URL, init: RequestInit) => Response | Promise<Response>,
): typeof fetch {
  return vi.fn(async (input: URL | RequestInfo, init?: RequestInit) =>
    implementation(new URL(String(input)), init || {}),
  ) as unknown as typeof fetch;
}

describe("HTTP helpers", () => {
  it("removes sensitive headers and nested credentials", async () => {
    const fetchFn = mockFetch(() =>
      Response.json(
        {
          latestApiToken: "atk_fakefakefakefake",
          curl: "curl 'https://api.example/?token=atk_fakefakefakefake' -H 'x-api-token: atk_fakefakefakefake'",
          tokenUsage: 12,
        },
        {
          headers: {
            "set-cookie": "secret-cookie",
            "x-api-token": "secret-token",
            "x-request-id": "request-1",
            "x-worker-name": "search-worker-1",
          },
        },
      ),
    );
    const result = await request("GET", "https://www.scrapethissite.com/", {
      fetchFn,
    });
    expect(result.headers).not.toHaveProperty("set-cookie");
    expect(result.headers).not.toHaveProperty("x-api-token");
    expect(result.headers).not.toHaveProperty("x-worker-name");
    expect(result.headers["x-request-id"]).toBe("request-1");
    expect(result.data).toMatchObject({
      latestApiToken: "[REDACTED]",
      tokenUsage: 12,
    });
    expect(JSON.stringify(result)).not.toContain("atk_fakefakefakefake");
  });

  it("preserves extracted scraper data while redacting credential metadata", () => {
    const sanitized = sanitizeResponseData({
      data: {
        id: "result-1",
        scraperId: "scraper-1",
        data: { token: "user-requested-value" },
        latestApiToken: "atk_fakefakefakefake",
      },
    });
    expect(sanitized).toEqual({
      data: {
        id: "result-1",
        scraperId: "scraper-1",
        data: { token: "user-requested-value" },
        latestApiToken: "[REDACTED]",
      },
    });
  });

  it.each([
    "access_token",
    "id_token",
    "refresh_token",
    "key",
    "password",
    "secret",
    "client_secret",
    "X-Goog-Credential",
    "X-Goog-Signature",
  ])("redacts the %s URL parameter", (key) => {
    expect(
      redactSensitiveString(`https://example.com/a?${key}=abc123&x=1`),
    ).toBe(`https://example.com/a?${key}=[REDACTED]&x=1`);
  });

  it("redacts URL userinfo and OAuth fragment tokens", () => {
    expect(redactSensitiveString("https://user:abc123@example.com/a")).toBe(
      "https://[REDACTED]@example.com/a",
    );
    expect(redactSensitiveString("https://example.com/@user?x=a@b")).toBe(
      "https://example.com/@user?x=a@b",
    );
    expect(
      redactSensitiveString(
        "https://example.com/cb#access_token=abc123&token_type=bearer",
      ),
    ).toBe("https://example.com/cb#access_token=[REDACTED]&token_type=bearer");
  });

  it("preserves non-JSON response bodies exactly", async () => {
    const html = "<p>Product token: atk_abcdefghijkl</p>";
    const fetchFn = mockFetch(
      () => new Response(html, { headers: { "content-type": "text/html" } }),
    );
    const result = await request("GET", "https://www.scrapethissite.com/", {
      fetchFn,
    });
    expect(result.data).toBe(html);
  });

  it("returns a safe timeout envelope", async () => {
    const fetchFn = vi.fn(
      (_input: URL | RequestInfo, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          );
        }),
    ) as unknown as typeof fetch;
    const result = await request("GET", "https://www.scrapethissite.com/", {
      timeout: 0.001,
      fetchFn,
    });
    expect(result).toMatchObject({
      status_code: null,
      data: null,
      headers: {},
    });
    expect(result.error).toContain("timed out");
  });
});

// A request's query fields, in the order they were sent.
const sent = (url: URL) => [...url.searchParams];
const page = "https://example.com";

describe("integration service contract", () => {
  it.each([
    [
      "scrapeHtml",
      (options: RequestOptions) => scrapeHtml(page, options),
      [
        ["url", page],
        ["html", "true"],
        ["markdown", "false"],
        ["timeout", "300"],
        ["warmStart", "false"],
        ["blockResources", "false"],
        ["saveResult", "true"],
        ["maxAge", "0"],
        ["screenshot", "false"],
      ],
    ],
    [
      "scrapeMarkdown",
      (options: RequestOptions) => scrapeMarkdown(page, options),
      [
        ["url", page],
        ["markdown", "true"],
        ["html", "false"],
        ["screenshot", "false"],
        ["timeout", "300"],
        ["warmStart", "false"],
        ["blockResources", "false"],
        ["saveResult", "true"],
        ["maxAge", "0"],
      ],
    ],
    [
      "getScreenshot",
      (options: RequestOptions) => getScreenshot(page, options),
      [
        ["url", page],
        ["screenshot", "full"],
        ["html", "false"],
        ["markdown", "false"],
        ["browserRendering", "true"],
        ["timeout", "300"],
        ["saveResult", "true"],
        ["maxAge", "0"],
      ],
    ],
    [
      "scrapeJson",
      (options: RequestOptions) => scrapeJson(page, options),
      [
        ["url", page],
        ["prompt", "Extract all data as complete as possible."],
        ["agent", "general"],
        ["html", "true"],
        ["timeout", "300"],
        ["warmStart", "false"],
        ["blockResources", "false"],
        ["saveResult", "true"],
        ["maxAge", "0"],
        ["screenshot", "false"],
      ],
    ],
    [
      "scrapeBrand",
      (options: RequestOptions) => scrapeBrand(page, options),
      [
        ["action", "brand-scraping"],
        ["url", page],
        ["bundle", "none"],
      ],
    ],
    [
      "webSearch",
      (options: RequestOptions) => webSearch("  web scraping  ", options),
      [
        ["action", "websearch"],
        ["query", "web scraping"],
        ["numResults", "10"],
      ],
    ],
    [
      "enrichPerson",
      (options: RequestOptions) =>
        enrichPerson({ email: " jane@acme.test " }, options),
      [
        ["action", "people-enrichment"],
        ["email", "jane@acme.test"],
        ["enrichment", "email"],
      ],
    ],
    [
      "enrichCompany",
      (options: RequestOptions) =>
        enrichCompany(
          { companyName: "Acme", companyDomain: "acme.test" },
          options,
        ),
      [
        ["action", "company-enrichment"],
        ["companyName", "Acme"],
        ["companyDomain", "acme.test"],
      ],
    ],
  ] as const)(
    "GETs %s with its fixed values and defaults, in order",
    async (_name, call, fields) => {
      const fetchFn = mockFetch((url, init) => {
        expect(init.method).toBe("GET");
        expect(init.body).toBeUndefined();
        expect(`${url.origin}${url.pathname}`).toBe(
          "https://api.mrscraper.com/",
        );
        expect(sent(url)).toEqual(fields);
        expect(init.headers).toMatchObject({
          Authorization: "Bearer test",
          "x-api-token": "test",
        });
        return Response.json({ ok: true });
      });
      await call({ token: "test", fetchFn });
      expect(fetchFn).toHaveBeenCalledOnce();
    },
  );
  it("sends every input the caller sets, in order", async () => {
    const seen: string[][][] = [];
    const fetchFn = mockFetch((url) => {
      seen.push(sent(url));
      return Response.json({ ok: true });
    });
    const options = {
      token: "test",
      fetchFn,
      timeout: 120,
      waitForSelector: " #results ",
      geoCode: "GB",
      maxAge: 86400000,
      maxRetries: 0,
      tokenCap: 20,
    };
    const loading = {
      browserRendering: false,
      warmStart: true,
      blockResources: true,
    };
    const cookies = "session=abc123; theme=dark";
    await scrapeHtml(page, {
      ...options,
      ...loading,
      screenshot: true,
      cookies,
    });
    await scrapeMarkdown(page, { ...options, ...loading, cookies });
    await getScreenshot(page, {
      ...options,
      screenshot: "1920x1080-75",
      cookies,
    });
    await scrapeJson(page, {
      ...options,
      ...loading,
      prompt: "List the titles.",
      html: false,
      screenshot: true,
    });
    // waitForSelector sends browserRendering=true although false was chosen.
    const rendered = [
      ["browserRendering", "true"],
      ["timeout", "120"],
    ];
    const loaded = [
      ["warmStart", "true"],
      ["blockResources", "true"],
    ];
    const rest = [
      ["waitForSelector", "#results"],
      ["geoCode", "gb"],
      ["saveResult", "true"],
      ["tokenCap", "20"],
      ["maxAge", "86400000"],
      ["maxRetries", "0"],
    ];
    expect(seen).toEqual([
      [
        ["url", page],
        ["html", "true"],
        ["markdown", "false"],
        ...rendered,
        ...loaded,
        ...rest,
        ["screenshot", "true"],
        ["cookies", cookies],
      ],
      [
        ["url", page],
        ["markdown", "true"],
        ["html", "false"],
        ["screenshot", "false"],
        ...rendered,
        ...loaded,
        ...rest,
        ["cookies", cookies],
      ],
      [
        ["url", page],
        ["screenshot", "1920x1080-75"],
        ["html", "false"],
        ["markdown", "false"],
        ...rendered,
        ...rest,
        ["cookies", cookies],
      ],
      [
        ["url", page],
        ["prompt", "List the titles."],
        ["agent", "general"],
        ["html", "false"],
        ...rendered,
        ...loaded,
        ...rest,
        ["screenshot", "true"],
      ],
    ]);
  });
  it.each([
    ["scrapeHtml", {}, null],
    ["scrapeHtml", { browserRendering: false }, "false"],
    ["scrapeHtml", { screenshot: true }, "true"],
    ["scrapeHtml", { browserRendering: false, screenshot: true }, "true"],
    ["scrapeHtml", { browserRendering: false, waitForSelector: "#a" }, "true"],
    ["scrapeMarkdown", {}, null],
    ["scrapeMarkdown", { browserRendering: true }, "true"],
    [
      "scrapeMarkdown",
      { browserRendering: false, waitForSelector: "#a" },
      "true",
    ],
    ["scrapeJson", { screenshot: true }, null],
    ["scrapeJson", { browserRendering: false }, "false"],
    ["scrapeJson", { waitForSelector: "#a" }, "true"],
  ] as const)(
    "%s with %j sends browserRendering %s",
    async (name, input, expected) => {
      const fetchFn = mockFetch(() => Response.json({ ok: true }));
      await { scrapeHtml, scrapeMarkdown, scrapeJson }[name](page, {
        token: "test",
        fetchFn,
        ...input,
      });
      const [url] = vi.mocked(fetchFn).mock.calls[0]!;
      expect(new URL(String(url)).searchParams.get("browserRendering")).toBe(
        expected,
      );
    },
  );
  it("sends cookies as given, URL-encoded by the query string", async () => {
    const fetchFn = mockFetch(() => Response.json({ ok: true }));
    await scrapeMarkdown(page, {
      token: "test",
      fetchFn,
      cookies: "cookie_name=value",
    });
    const [url] = vi.mocked(fetchFn).mock.calls[0]!;
    expect(String(url)).toMatch(/&cookies=cookie_name%3Dvalue$/);
  });
  // Fails the request instead of reaching the network if validation lets a call through.
  const offline = {
    token: "test",
    fetchFn: mockFetch(() => {
      throw new Error("unexpected request");
    }),
  };
  it.each([
    ["url", () => scrapeHtml("ftp://example.com", offline)],
    ["timeout", () => scrapeMarkdown(page, { ...offline, timeout: 0 })],
    ["timeout", () => scrapeMarkdown(page, { ...offline, timeout: 331 })],
    [
      "waitForSelector",
      () => scrapeHtml(page, { ...offline, waitForSelector: "x".repeat(501) }),
    ],
    [
      "waitForSelector",
      () => scrapeHtml(page, { ...offline, waitForSelector: " " }),
    ],
    ["geoCode", () => getScreenshot(page, { ...offline, geoCode: "usa" })],
    ["maxAge", () => scrapeJson(page, { ...offline, maxAge: 604_800_001 })],
    ["maxRetries", () => scrapeJson(page, { ...offline, maxRetries: -1 })],
    ["tokenCap", () => scrapeHtml(page, { ...offline, tokenCap: -1 })],
    ["tokenCap", () => scrapeHtml(page, { ...offline, tokenCap: 1.5 })],
    ["cookies", () => scrapeMarkdown(page, { ...offline, cookies: "" })],
    ["cookies", () => scrapeMarkdown(page, { ...offline, cookies: " " })],
    [
      "screenshot",
      () =>
        scrapeHtml(page, {
          ...offline,
          screenshot: "full" as unknown as boolean,
        }),
    ],
    ["prompt", () => scrapeJson(page, { ...offline, prompt: " " })],
    ["query", () => webSearch(" ", offline)],
    ["query", () => webSearch("a".repeat(1001), offline)],
    ["country", () => webSearch("q", { ...offline, country: "usa" })],
    ["numResults", () => webSearch("q", { ...offline, numResults: 9 })],
    ["numResults", () => webSearch("q", { ...offline, numResults: 101 })],
    ["person", () => enrichPerson({}, offline)],
    ["person", () => enrichPerson({ fullName: "Jane Doe" }, offline)],
    ["email", () => enrichPerson({ email: " " }, offline)],
    [
      "enrichment",
      () =>
        enrichPerson(
          { email: "jane@acme.test", enrichment: "all" as "full" },
          offline,
        ),
    ],
    ["company", () => enrichCompany({}, offline)],
    ["companyName", () => enrichCompany({ companyName: " " }, offline)],
  ])("rejects an invalid %s before any request", async (name, call) => {
    await expect(call()).rejects.toThrow(name);
    expect(offline.fetchFn).not.toHaveBeenCalled();
  });
  it("accepts only the documented screenshot areas", async () => {
    const fetchFn = mockFetch(() => Response.json({ ok: true }));
    for (const screenshot of ["full", "top", "100x3840", "1280x800-25"])
      await getScreenshot(page, { token: "test", fetchFn, screenshot });
    for (const screenshot of ["side", "99x800", "1280x3841", "1280x800-301"])
      await expect(
        getScreenshot(page, { token: "test", fetchFn, screenshot }),
      ).rejects.toThrow(/screenshot must be/);
    expect(fetchFn).toHaveBeenCalledTimes(4);
  });
  it.each([
    [
      "scrapeHtml",
      (fetchFn: typeof fetch) => scrapeHtml(page, { token: "test", fetchFn }),
      330,
    ],
    [
      "getScreenshot with timeout 60",
      (fetchFn: typeof fetch) =>
        getScreenshot(page, { token: "test", fetchFn, timeout: 60 }),
      90,
    ],
    [
      "scrapeBrand",
      (fetchFn: typeof fetch) => scrapeBrand(page, { token: "test", fetchFn }),
      120,
    ],
    [
      "webSearch",
      (fetchFn: typeof fetch) => webSearch("q", { token: "test", fetchFn }),
      120,
    ],
    [
      "enrichPerson",
      (fetchFn: typeof fetch) =>
        enrichPerson({ email: "jane@acme.test" }, { token: "test", fetchFn }),
      120,
    ],
    [
      "status",
      (fetchFn: typeof fetch) => getSubscriptionAccountApi("test", { fetchFn }),
      600,
    ],
  ] as const)(
    "gives %s its standard HTTP deadline",
    async (_name, call, seconds) => {
      // An aborted request reports the deadline it was given.
      const fetchFn = mockFetch(() => {
        throw new DOMException("Aborted", "AbortError");
      });
      expect((await call(fetchFn)).error).toBe(
        `Request timed out after ${seconds}s`,
      );
    },
  );
  it("reads status from the platform endpoint", async () => {
    const fetchFn = mockFetch((url, init) => {
      expect(init.method).toBe("GET");
      expect(url.href).toBe(
        "https://api.app.mrscraper.com/api/v1/subscription-accounts",
      );
      expect(init.headers).toMatchObject({
        accept: "application/json",
        Authorization: "Bearer test",
        "x-api-token": "test",
      });
      return Response.json({ data: { tokenLimit: 100 } });
    });
    await getSubscriptionAccountApi("test", { fetchFn });
  });
  it.each([
    ["an API key", "test", "test"],
    ["an OAuth access token", "header.payload.signature", undefined],
  ])(
    "POSTs feedback to the platform endpoint with %s",
    async (_credential, token, apiToken) => {
      const calls: Array<{ url: URL; init: RequestInit }> = [];
      const fetchFn = mockFetch((url, init) => {
        calls.push({ url, init });
        return Response.json({ received: 2 }, { status: 201 });
      });
      const feedback = {
        calls: [
          {
            tool: "scrapeMarkdown",
            target: page,
            rating: "bad",
            issue: "wrong_content",
            note: "Returned the same products as page 1.",
          },
          { tool: "webSearch", target: "web scraping", rating: "good" },
        ],
      };
      expect(await sendFeedback(token, feedback, { fetchFn })).toMatchObject({
        status_code: 201,
        data: { received: 2 },
      });
      expect(calls).toHaveLength(1);
      const { url, init } = calls[0]!;
      expect(init.method).toBe("POST");
      expect(url.href).toBe("https://api.app.mrscraper.com/api/v1/feedback");
      const headers = init.headers as Record<string, string>;
      expect(headers).toMatchObject({
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        accept: "application/json",
      });
      expect(headers["x-api-token"]).toBe(apiToken);
      expect(JSON.parse(String(init.body))).toEqual(feedback);
    },
  );
  it("redacts credentials in feedback targets and notes", async () => {
    let body: unknown;
    const fetchFn = mockFetch((_url, init) => {
      body = JSON.parse(String(init.body));
      return Response.json({ received: 1 }, { status: 201 });
    });
    const call = { tool: "scrapeHtml", rating: "bad", issue: "refused" };
    await sendFeedback(
      "test",
      {
        calls: [
          {
            ...call,
            target:
              "https://files.example.com/r.pdf?X-Amz-Signature=abc123&x=1",
            note: "A sign-in page came back for https://example.com/a?token=abc123 instead.",
          },
        ],
      },
      { fetchFn },
    );
    expect(body).toEqual({
      calls: [
        {
          ...call,
          target:
            "https://files.example.com/r.pdf?X-Amz-Signature=[REDACTED]&x=1",
          note: "A sign-in page came back for https://example.com/a?token=[REDACTED] instead.",
        },
      ],
    });
  });
  it("cuts redacted feedback back to the endpoint's limits", async () => {
    let body: unknown;
    const fetchFn = mockFetch((_url, init) => {
      body = JSON.parse(String(init.body));
      return Response.json({ received: 1 }, { status: 201 });
    });
    const path = "a".repeat(2020);
    const words = "a".repeat(492);
    const call = { tool: "scrapeHtml", rating: "bad", issue: "refused" };
    // 2048 and 500 characters, each 9 longer once x becomes [REDACTED].
    await sendFeedback(
      "test",
      {
        calls: [
          {
            ...call,
            target: `https://example.com/${path}?token=x`,
            note: `${words}?token=x`,
          },
        ],
      },
      { fetchFn },
    );
    expect(body).toEqual({
      calls: [
        {
          ...call,
          target: `https://example.com/${path}?token=[`,
          note: `${words}?token=[`,
        },
      ],
    });
  });
  it("POSTs scrapeJson when the GET URL is longer than 8,000 characters", async () => {
    const calls: Array<{ url: URL; init: RequestInit }> = [];
    const fetchFn = mockFetch((url, init) => {
      calls.push({ url, init });
      return Response.json({ ok: true });
    });
    const options = { token: "test", fetchFn, maxRetries: 0 };
    await scrapeJson(page, { ...options, prompt: "a" });
    // The GET URL length without the prompt, which encodes "a" as one character.
    const rest = String(calls[0]!.url).length - 1;
    await scrapeJson(page, { ...options, prompt: "a".repeat(8000 - rest) });
    const prompt = "a".repeat(8001 - rest);
    await scrapeJson(page, { ...options, prompt });
    expect(calls.map((call) => call.init.method)).toEqual([
      "GET",
      "GET",
      "POST",
    ]);
    expect(String(calls[1]!.url)).toHaveLength(8000);
    const post = calls[2]!;
    expect(post.init.headers).toMatchObject({
      "Content-Type": "application/json",
    });
    expect(JSON.parse(String(post.init.body))).toEqual({
      url: page,
      prompt,
      agent: "general",
    });
    expect(sent(post.url)).toEqual([
      ["html", "true"],
      ["timeout", "300"],
      ["warmStart", "false"],
      ["blockResources", "false"],
      ["saveResult", "true"],
      ["maxAge", "0"],
      ["maxRetries", "0"],
      ["screenshot", "false"],
    ]);
  });
  it("OAuth JWT credentials stay only in Authorization", async () => {
    const fetchFn = mockFetch((url, init) => {
      expect(url.searchParams.has("token")).toBe(false);
      expect(init.headers).toMatchObject({
        Authorization: "Bearer header.payload.signature",
      });
      expect(init.headers).not.toHaveProperty("x-api-token");
      return Response.json({ ok: true });
    });
    await scrapeHtml(page, {
      token: "header.payload.signature",
      fetchFn,
    });
  });
});
