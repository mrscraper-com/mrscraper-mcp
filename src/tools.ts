import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  scrapeHtml,
  scrapeMarkdown,
  getScreenshot,
  scrapeBrand,
  scrapeJson,
  webSearch,
  getSubscriptionAccountApi,
  isScreenshotArea,
  DEFAULT_JSON_PROMPT,
  MAX_AGE_LIMIT,
  SCREENSHOT_AREA_PATTERN,
} from "./api.js";
import { type ToolSurface } from "./config.js";
import { widgetMeta } from "./widgets/index.js";

export interface ToolDependencies {
  fetchFn?: typeof fetch;
}
export const apiResponseSchema = z.object({
  status_code: z
    .number()
    .int()
    .nullable()
    .describe("Upstream HTTP status, or null for a network failure."),
  data: z.json().describe("Parsed response JSON or text."),
  headers: z
    .record(z.string(), z.string())
    .describe("Response headers with credentials removed."),
  error: z.string().optional(),
});
const url = z
  .url({ protocol: /^https?$/ })
  .describe("Absolute HTTP or HTTPS URL of the page to process.");
const countryCode = z.string().regex(/^[A-Za-z]{2}$/);
// Inputs with a default always send it. The others are optional without a default, so
// nothing is sent for them unless the caller sets them.
const browserRendering = z
  .boolean()
  .optional()
  .describe(
    "Whether to load the page in a browser: true enables it, false disables it unless required. Omit to try without a browser first and switch automatically if blocked. waitForSelector forces true.",
  );
const timeout = z
  .number()
  .int()
  .min(1)
  .max(330)
  .default(300)
  .describe(
    "Maximum seconds to wait for the page to fully load before the request times out. Increase for slow or complex pages.",
  );
const warmStart = z
  .boolean()
  .default(false)
  .describe("Warm up session before going directly to the target URL.");
const blockResources = z
  .boolean()
  .default(false)
  .describe(
    "Block images, fonts, and stylesheets from loading. Speeds up scraping and reduces bandwidth usage.",
  );
const waitForSelector = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .optional()
  .describe(
    "Pause until a specific CSS selector or text appears on the page. Useful for content that loads asynchronously after the initial page load. Requires a rendered page. Setting this parameter automatically forces browserRendering to true.",
  );
const geoCode = countryCode
  .optional()
  .describe(
    "Two-letter country code to load the page from, sent in lowercase.",
  );
const maxAge = z
  .number()
  .int()
  .min(0)
  .max(MAX_AGE_LIMIT)
  .default(0)
  .describe(
    "Return a cached result of the same request when it is newer than the selected age. Set to 0 to always fetch fresh results. A cached result costs the same tokens as the original scrape.",
  );
const maxRetries = z
  .number()
  .int()
  .min(0)
  .optional()
  .describe(
    "Maximum number of retries, as a nonnegative integer. Omit this parameter for no limit.",
  );
const tokenCap = z
  .number()
  .int()
  .min(0)
  .optional()
  .describe(
    "Maximum total tokens the scrape and its retries can use. Automatic retries are bounded by this cap, so the total tokens for a single run stay at or below the value you set. Omit for no limit.",
  );
const cookies = z
  .string()
  .min(1)
  .refine((value) => Boolean(value.trim()), "cookies must be non-empty")
  .optional()
  .describe(
    "Cookies to send to the target site, as name=value pairs separated by semicolons (URL-encoded), for pages behind a login session. The gateway sends them as the Cookie header and never forwards the parameter itself. A standard Cookie request header works too; this parameter wins when both are sent. Requests with cookies skip the result cache.",
  );
const screenshotArea = z
  .string()
  .regex(SCREENSHOT_AREA_PATTERN)
  .refine(
    isScreenshotArea,
    "Width and height must be 100 to 3840 and zoom 25 to 300.",
  );
export const scrapeHtmlInputSchema = z
  .object({
    url,
    browserRendering,
    timeout,
    warmStart,
    blockResources,
    waitForSelector,
    geoCode,
    maxAge,
    maxRetries,
    screenshot: z
      .boolean()
      .default(false)
      .describe(
        "Capture a screenshot too (forces browser rendering). Set to true to include a screenshot, or false (default) for none.",
      ),
    tokenCap,
    cookies,
  })
  .strict();
export const scrapeMarkdownInputSchema = z
  .object({
    url,
    browserRendering,
    timeout,
    warmStart,
    blockResources,
    waitForSelector,
    geoCode,
    maxAge,
    maxRetries,
    tokenCap,
    cookies,
  })
  .strict();
export const getScreenshotInputSchema = z
  .object({
    url,
    screenshot: screenshotArea
      .default("full")
      .describe(
        "full (default) captures the entire scroll height, top captures the first viewport, or a custom size WIDTHxHEIGHT with optional -ZOOM, e.g. 1280x800 or 1920x1080-75. Width/height 100 to 3840, zoom 25 to 300.",
      ),
    timeout,
    waitForSelector,
    geoCode,
    maxAge,
    maxRetries,
    tokenCap,
    cookies,
  })
  .strict();
export const scrapeBrandInputSchema = z.object({ url }).strict();
export const scrapeJsonInputSchema = z
  .object({
    url,
    prompt: z
      .string()
      .min(1)
      .refine((value) => Boolean(value.trim()), "prompt must be non-empty")
      .default(DEFAULT_JSON_PROMPT)
      .describe(
        "Describe the data shape you want back (e.g. fields like title, price, rating). This prompt only parses the scraped content. It cannot instruct the scraper flow itself.",
      ),
    html: z
      .boolean()
      .default(true)
      .describe("Whether to include the page HTML in the response."),
    browserRendering,
    timeout,
    warmStart,
    blockResources,
    waitForSelector,
    geoCode,
    maxAge,
    maxRetries,
    screenshot: z
      .boolean()
      .default(false)
      .describe("Whether to include a base64 screenshot in the response."),
    tokenCap,
  })
  .strict();
export const webSearchInputSchema = z
  .object({
    query: z
      .string()
      .trim()
      .min(1)
      .refine(
        (value) => [...value].length <= 1000,
        "query must be 1 to 1000 characters",
      )
      .describe(
        "Search query text, trimmed before sending, containing 1 to 1000 characters.",
      ),
    country: countryCode
      .optional()
      .describe("Two-letter country code to search from, sent in lowercase."),
    numResults: z
      .number()
      .int()
      .min(10)
      .max(100)
      .default(10)
      .describe(
        "Number of search results to request, as an integer from 10 to 100. Fewer results may be returned.",
      ),
  })
  .strict();
export const statusInputSchema = z.object({}).strict();
export const statusOutputSchema = apiResponseSchema;

function isApiFailure(result: Record<string, unknown>): boolean {
  return Boolean(
    result.error ||
    (typeof result.status_code === "number" && result.status_code >= 400),
  );
}
export async function statusTool(
  token: string,
  _input: z.infer<typeof statusInputSchema> = {},
  dependencies: ToolDependencies = {},
): Promise<Record<string, unknown>> {
  return getSubscriptionAccountApi(token, dependencies);
}

export function asStructured(result: Record<string, unknown>) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }],
    structuredContent: result,
    ...(isApiFailure(result) ? { isError: true } : {}),
  };
}
export const TOOL_DESCRIPTIONS = {
  status:
    "Return the raw account status API response without summarizing, redacting body fields, or adding calculated fields.",
  scrapeHtml: "Retrieve the raw HTML of a page. Browser rendering is optional.",
  scrapeMarkdown:
    "Retrieve a page as clean Markdown. Browser rendering is optional.",
  getScreenshot:
    "Capture a base64 PNG screenshot of the full page, the first viewport, or a custom viewport. Browser rendering is always enabled.",
  scrapeBrand:
    "Extract a website's colors, typography, logos, and social links as JSON.",
  scrapeJson:
    "Extract structured JSON from a page using a natural-language prompt.",
  webSearch:
    "Search the web and return ranked results with titles, URLs, descriptions, and sources.",
} as const;

// Anthropic's directory refused cookies, warm start and switching to a browser when a site
// blocks the request (Claude plugin 0.6.0, 2026-12-07). Claude sign-ins get the page tools
// without them, with the browserRendering wording the directory accepted in the plugin.
const claudeBrowserRendering = browserRendering.describe(
  "Whether to load the page in a browser: true enables it, false disables it unless required. Omit to let MrScraper decide whether the page needs one. waitForSelector forces true.",
);
function inputSchemaFor(
  schema: z.ZodObject,
  surface: ToolSurface,
): z.ZodObject {
  if (surface === "default") return schema;
  // Rest instead of .omit(), which throws for keys a schema lacks; keeps the key order.
  const { cookies: _cookies, warmStart: _warmStart, ...shape } = schema.shape;
  if ("browserRendering" in shape)
    shape.browserRendering = claudeBrowserRendering;
  return z.strictObject(shape);
}

export function registerTools(
  server: McpServer,
  getToken: () => string,
  dependencies: ToolDependencies = {},
  surface: ToolSurface = "default",
): void {
  server.registerTool(
    "status",
    {
      title: "Account Status",
      description: TOOL_DESCRIPTIONS.status,
      inputSchema: statusInputSchema,
      outputSchema: statusOutputSchema,
      annotations: {
        title: "Account Status",
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
      _meta: widgetMeta("status"),
    },
    async (input) =>
      asStructured(await statusTool(getToken(), input, dependencies)),
  );
  server.registerTool(
    "scrapeHtml",
    {
      title: "Scrape HTML",
      description: TOOL_DESCRIPTIONS.scrapeHtml,
      inputSchema: inputSchemaFor(scrapeHtmlInputSchema, surface),
      outputSchema: apiResponseSchema,
      annotations: {
        title: "Scrape HTML",
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async (input) => {
      const { url, ...options } = scrapeHtmlInputSchema.parse(input);
      return asStructured(
        await scrapeHtml(url, {
          ...options,
          token: getToken(),
          ...dependencies,
        }),
      );
    },
  );
  server.registerTool(
    "scrapeMarkdown",
    {
      title: "Scrape Markdown",
      description: TOOL_DESCRIPTIONS.scrapeMarkdown,
      inputSchema: inputSchemaFor(scrapeMarkdownInputSchema, surface),
      outputSchema: apiResponseSchema,
      annotations: {
        title: "Scrape Markdown",
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async (input) => {
      const { url, ...options } = scrapeMarkdownInputSchema.parse(input);
      return asStructured(
        await scrapeMarkdown(url, {
          ...options,
          token: getToken(),
          ...dependencies,
        }),
      );
    },
  );
  server.registerTool(
    "getScreenshot",
    {
      title: "Get Screenshot",
      description: TOOL_DESCRIPTIONS.getScreenshot,
      inputSchema: inputSchemaFor(getScreenshotInputSchema, surface),
      outputSchema: apiResponseSchema,
      annotations: {
        title: "Get Screenshot",
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async (input) => {
      const { url, ...options } = getScreenshotInputSchema.parse(input);
      return asStructured(
        await getScreenshot(url, {
          ...options,
          token: getToken(),
          ...dependencies,
        }),
      );
    },
  );
  server.registerTool(
    "scrapeBrand",
    {
      title: "Scrape Brand",
      description: TOOL_DESCRIPTIONS.scrapeBrand,
      inputSchema: scrapeBrandInputSchema,
      outputSchema: apiResponseSchema,
      annotations: {
        title: "Scrape Brand",
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async (input) => {
      const { url, ...options } = scrapeBrandInputSchema.parse(input);
      return asStructured(
        await scrapeBrand(url, {
          ...options,
          token: getToken(),
          ...dependencies,
        }),
      );
    },
  );
  server.registerTool(
    "scrapeJson",
    {
      title: "Scrape JSON",
      description: TOOL_DESCRIPTIONS.scrapeJson,
      inputSchema: inputSchemaFor(scrapeJsonInputSchema, surface),
      outputSchema: apiResponseSchema,
      annotations: {
        title: "Scrape JSON",
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async (input) => {
      const { url, ...options } = scrapeJsonInputSchema.parse(input);
      return asStructured(
        await scrapeJson(url, {
          ...options,
          token: getToken(),
          ...dependencies,
        }),
      );
    },
  );
  server.registerTool(
    "webSearch",
    {
      title: "Web Search",
      description: TOOL_DESCRIPTIONS.webSearch,
      inputSchema: webSearchInputSchema,
      outputSchema: apiResponseSchema,
      annotations: {
        title: "Web Search",
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: true,
      },
      _meta: widgetMeta("webSearch"),
    },
    async (input) => {
      const { query, ...options } = webSearchInputSchema.parse(input);
      return asStructured(
        await webSearch(query, {
          ...options,
          token: getToken(),
          ...dependencies,
        }),
      );
    },
  );
}
