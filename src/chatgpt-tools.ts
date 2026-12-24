// shortcut: ChatGPT and Codex sign-ins get these frozen 0.6.2 tools instead of the v1.3 ones in
// tools.ts; once OpenAI approves ChatGPT plugin 0.4.2, delete this module so they get v1.3, and resubmit.
// Their calls still go through the v1.3 request builders.
// When you delete it, keep passing the invoking/invoked status to widgetMeta for these
// sign-ins only: other clients must not get the openai/toolInvocation/* keys.
// Keep sendFeedback (ChatGPT plugin 0.6.0) and enrichPerson and enrichCompany (ChatGPT plugin
// 0.7.0) for these sign-ins only, too.
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  scrapeHtml,
  scrapeMarkdown,
  getScreenshot,
  scrapeBrand,
  scrapeJson,
  webSearch,
  sendFeedback,
  enrichPerson,
  enrichCompany,
  PERSON_ENRICHMENT_LEVELS,
  isScreenshotArea,
  MAX_AGE_LIMIT,
  SCREENSHOT_AREA_PATTERN,
} from "./api.js";
import {
  apiResponseSchema,
  asStructured,
  statusInputSchema,
  statusOutputSchema,
  statusTool,
  type ToolDependencies,
} from "./tools.js";
import { widgetMeta } from "./widgets/index.js";

export const CHATGPT_SERVER_INSTRUCTIONS =
  "MrScraper provides ten services. `status`: Return the raw account status API response without summarizing, redacting body fields, or adding calculated fields. `scrapeHtml`: Retrieve the raw HTML of a page. Browser rendering and a screenshot are optional. `scrapeMarkdown`: Retrieve a page as Markdown. Browser rendering is optional. `getScreenshot`: Capture a base64 PNG screenshot of the full page, the top viewport, or a custom viewport size. Browser rendering is always enabled. `scrapeBrand`: Extract a website's colors, typography, logos, and social links as JSON. `scrapeJson`: Extract structured JSON from a page using a natural-language prompt. Append Json Schema: and a JSON schema to shape the output. `webSearch`: Search the web and return ranked results with titles, URLs, descriptions, and sources. `sendFeedback`: Send feedback to MrScraper about earlier MrScraper calls in this conversation. `enrichPerson`: Find a person's professional profile, work email, and phone numbers for business outreach. `enrichCompany`: Find a company's firmographic data. Scraping, search, and enrichment consume quota and require scrape:read. Tools authenticate through the MCP connection and do not accept tokens as arguments.";

const url = z
  .url({ protocol: /^https?$/ })
  .describe("URL of the page to scrape. Must include the protocol (https://).");
const countryCode = z.string().regex(/^[A-Za-z]{2}$/);
const browserRendering = z
  .boolean()
  .optional()
  .describe(
    "Controls whether the page is loaded in a browser. Leave it out to let MrScraper decide whether the page needs one. Set true to always load the page in a browser, which JavaScript-heavy sites, SPAs, and pages that load content dynamically need. Set false to never use a browser.",
  );
const timeout = z
  .number()
  .int()
  .min(1)
  .max(330)
  .optional()
  .describe(
    "Maximum seconds to wait for the scrape before the request times out, from 1 to 330. Increase for slow or complex pages. Defaults to 300.",
  );
const warmStart = z
  .boolean()
  .optional()
  .describe(
    "Opens the site's home page first to warm the session before loading the target URL. Useful for sites that expect a normal browsing session before deeper pages.",
  );
const blockResources = z
  .boolean()
  .optional()
  .describe(
    "Blocks images, fonts, and stylesheets from loading. Speeds up scraping and reduces bandwidth usage.",
  );
const waitForSelector = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .optional()
  .describe(
    "Waits until a specific CSS selector or text appears on the page before returning it, such as #results. Up to 500 characters. Useful for content that loads asynchronously after the initial page load.",
  );
const geoCode = countryCode
  .optional()
  .describe(
    "Two-letter country code to load the page from, such as us or gb. Defaults to the United States.",
  );
const maxAge = z
  .number()
  .int()
  .min(0)
  .max(MAX_AGE_LIMIT)
  .default(0)
  .describe(
    "Serves a cached result of the same request when it is newer than this age, in milliseconds, such as 86400000 for 1 day. Up to 604800000 (7 days). 0, the default, always scrapes fresh. A cached result costs the same tokens as the original scrape.",
  );
const maxRetries = z
  .number()
  .int()
  .min(0)
  .optional()
  .describe("Maximum number of retries for the request. Omit for no limit.");
const screenshotArea = z
  .string()
  .regex(SCREENSHOT_AREA_PATTERN)
  .refine(
    isScreenshotArea,
    "Width and height must be 100 to 3840 and zoom 25 to 300.",
  );
const scrapeHtmlInputSchema = z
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
    screenshot: screenshotArea
      .optional()
      .describe(
        "Also captures a screenshot of the rendered page as a base64-encoded PNG: full captures the entire scroll height, top captures the first viewport, and <width>x<height> sets the viewport size in pixels with an optional -<zoom> percent, such as 1280x800 or 1920x1080-75. Width and height range from 100 to 3840, zoom from 25 to 300. Setting it forces browser rendering. Leave it out for no screenshot.",
      ),
  })
  .strict();
const scrapeMarkdownInputSchema = z
  .object({
    url,
    browserRendering,
    timeout,
    geoCode,
    warmStart,
    blockResources,
    waitForSelector,
    maxAge,
    maxRetries,
  })
  .strict();
const getScreenshotInputSchema = z
  .object({
    url,
    screenshot: screenshotArea
      .default("full")
      .describe(
        "Screenshot area: full captures the entire scroll height (the default), top captures the first viewport, and <width>x<height> sets the viewport size in pixels with an optional -<zoom> percent, such as 1280x800 or 1920x1080-75. Width and height range from 100 to 3840, zoom from 25 to 300. The image is a base64-encoded PNG.",
      ),
    timeout,
    geoCode,
    waitForSelector,
    maxAge,
    maxRetries,
  })
  .strict();
const scrapeBrandInputSchema = z.object({ url }).strict();
const scrapeJsonInputSchema = z
  .object({
    url,
    prompt: z
      .string()
      .min(1)
      .refine((value) => Boolean(value.trim()), "prompt must be non-empty")
      .optional()
      .describe(
        'Description of the data shape you want back, for example fields like title, price, and rating. The prompt only parses the scraped content; it cannot instruct the scraper itself. To shape the output with a JSON schema, append it to the prompt as a Json Schema: section. Defaults to "Extract all data as complete as possible."',
      ),
    html: z
      .boolean()
      .default(true)
      .describe(
        "Returns the raw HTML of the scraped page in the response. On by default; set false to leave it out.",
      ),
    screenshot: z
      .boolean()
      .default(false)
      .describe(
        "Captures a screenshot of the rendered page as a base64-encoded image. Useful for verifying what the scraper actually saw. Off by default.",
      ),
    browserRendering,
    waitForSelector,
    warmStart,
    blockResources,
    timeout,
    geoCode,
    maxAge,
    maxRetries,
  })
  .strict();
const webSearchInputSchema = z
  .object({
    query: z
      .string()
      .trim()
      .min(1)
      .refine(
        (value) => [...value].length <= 1000,
        "query must be 1 to 1000 characters",
      )
      .describe("The search query, from 1 to 1000 characters."),
    country: countryCode
      .optional()
      .describe(
        "Two-letter country code to run the search from. Defaults to the United States.",
      ),
    numResults: z
      .number()
      .int()
      .min(10)
      .max(100)
      .optional()
      .describe(
        "How many results to return, from 10 to 100. The search may return fewer. Defaults to 10.",
      ),
  })
  .strict();
// Mirrors the body POST /feedback accepts.
const sendFeedbackInputSchema = z
  .object({
    calls: z
      .array(
        z
          .object({
            tool: z
              .enum([
                "scrapeHtml",
                "scrapeMarkdown",
                "getScreenshot",
                "scrapeBrand",
                "scrapeJson",
                "webSearch",
              ])
              .describe("The MrScraper tool that was called."),
            target: z
              .string()
              .trim()
              .min(1)
              .max(2048)
              .describe(
                "The URL or search query the call used, from 1 to 2048 characters.",
              ),
            rating: z
              .enum(["good", "partial", "bad"])
              .describe("How well the call worked."),
            issue: z
              .enum([
                "refused",
                "empty",
                "wrong_content",
                "missing_fields",
                "slow",
                "other",
              ])
              .optional()
              .describe(
                "What went wrong. Required when the rating is partial or bad.",
              ),
            note: z
              .string()
              .trim()
              .max(500)
              .optional()
              .describe(
                "A short note on what went wrong, up to 500 characters.",
              ),
          })
          .strict()
          .refine((call) => call.rating === "good" || call.issue, {
            message: "issue is required when the rating is partial or bad",
            path: ["issue"],
          }),
      )
      .min(1)
      .max(5)
      .describe("The calls to rate, from 1 to 5."),
  })
  .strict();

const identifier = (description: string) =>
  z.string().trim().min(1).max(500).optional().describe(description);
// The API also refuses a person without a usable identifier, before any request.
const enrichPersonInputSchema = z
  .object({
    linkedinUrl: z
      .url({ protocol: /^https?$/ })
      .optional()
      .describe(
        "LinkedIn profile URL of the person, e.g. https://www.linkedin.com/in/username/. The most precise input.",
      ),
    email: z
      .email()
      .optional()
      .describe(
        "Email address of the person, used when no LinkedIn URL is known.",
      ),
    fullName: identifier(
      "Full name of the person. Needs company or companyDomain too.",
    ),
    company: identifier("Company the person works at."),
    companyDomain: identifier(
      "Website domain of the person's company, e.g. stripe.com.",
    ),
    enrichment: z
      .enum(PERSON_ENRICHMENT_LEVELS)
      .optional()
      .describe(
        "What to find: profile (name, title, company, location; 50 tokens), email (profile and verified work email; 100 tokens), phone (profile and phone numbers; 250 tokens), or full (email and phone; 350 tokens). Tokens are charged only for data found. Defaults to email.",
      ),
  })
  .strict();
const enrichCompanyInputSchema = z
  .object({
    companyDomain: identifier(
      "Website domain of the company, e.g. stripe.com. The most precise input.",
    ),
    companyName: identifier("Name of the company."),
    linkedinSlug: identifier(
      "Slug of the company LinkedIn URL, e.g. stripe for https://www.linkedin.com/company/stripe/.",
    ),
    linkedinId: identifier("Numeric LinkedIn company ID."),
  })
  .strict();

const TOOL_DESCRIPTIONS = {
  status:
    "Return the raw account status API response without summarizing, redacting body fields, or adding calculated fields.",
  scrapeHtml:
    "Retrieve the raw HTML of a page. Browser rendering and a screenshot are optional.",
  scrapeMarkdown: "Retrieve a page as Markdown. Browser rendering is optional.",
  getScreenshot:
    "Capture a base64 PNG screenshot of the full page, the top viewport, or a custom viewport size. Browser rendering is always enabled.",
  scrapeBrand:
    "Extract a website's colors, typography, logos, and social links as JSON.",
  scrapeJson:
    "Extract structured JSON from a page using a natural-language prompt. Append Json Schema: and a JSON schema to shape the output.",
  webSearch:
    "Search the web and return ranked results with titles, URLs, descriptions, and sources.",
  sendFeedback:
    "Send feedback to MrScraper about earlier MrScraper calls in this conversation. Rate each call good, partial, or bad; for partial or bad, name the issue and add a short note on what went wrong. Use it when the site refused the request, a page came back empty or wrong, or a result missed requested data, or when the user asks to report a result. Send only the tool name, the URL or query used, the rating, the issue, and the note: never conversation text, personal information, or page content.",
  enrichPerson:
    "Find a person's professional profile (name, title, company, location), verified work email, and phone numbers from their LinkedIn profile URL, their email, or their full name with their company or company domain. Use it only for the business purpose the user asked about, such as sales, recruiting, or partnership outreach to a professional contact; never to locate, track, or profile a private individual. Ask for only the contact details the task needs: enrichment defaults to the work email. Tokens are charged only for data found; nothing found costs nothing.",
  enrichCompany:
    "Find a company's firmographic data (industry, employee count, revenue range, funding, headquarters location, and website and social links) from its domain, name, or LinkedIn page. Costs 100 tokens when the company is found and nothing otherwise.",
} as const;

// The 0.6.2 scrapeHtml screenshot is an area string: the builder is asked for screenshot=true,
// which forces browser rendering, and the area is sent in its place.
function withScreenshotArea(
  area: string,
  fetchFn: typeof fetch = fetch,
): typeof fetch {
  return (input, init) => {
    const target = new URL(String(input));
    target.searchParams.set("screenshot", area);
    return fetchFn(target, init);
  };
}

export function registerChatgptTools(
  server: McpServer,
  getToken: () => string,
  dependencies: ToolDependencies = {},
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
      _meta: widgetMeta("status", {
        invoking: "Checking your account…",
        invoked: "Account status loaded.",
      }),
    },
    async (input) =>
      asStructured(await statusTool(getToken(), input, dependencies)),
  );
  server.registerTool(
    "scrapeHtml",
    {
      title: "Scrape HTML",
      description: TOOL_DESCRIPTIONS.scrapeHtml,
      inputSchema: scrapeHtmlInputSchema,
      outputSchema: apiResponseSchema,
      annotations: {
        title: "Scrape HTML",
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async (input) => {
      const { url, screenshot, ...options } =
        scrapeHtmlInputSchema.parse(input);
      return asStructured(
        await scrapeHtml(url, {
          ...options,
          token: getToken(),
          ...dependencies,
          ...(screenshot === undefined
            ? {}
            : {
                screenshot: true,
                fetchFn: withScreenshotArea(screenshot, dependencies.fetchFn),
              }),
        }),
      );
    },
  );
  server.registerTool(
    "scrapeMarkdown",
    {
      title: "Scrape Markdown",
      description: TOOL_DESCRIPTIONS.scrapeMarkdown,
      inputSchema: scrapeMarkdownInputSchema,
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
      inputSchema: getScreenshotInputSchema,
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
      inputSchema: scrapeJsonInputSchema,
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
      _meta: widgetMeta("webSearch", {
        invoking: "Searching the web…",
        invoked: "Search complete.",
      }),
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
  server.registerTool(
    "sendFeedback",
    {
      title: "Send Feedback",
      description: TOOL_DESCRIPTIONS.sendFeedback,
      inputSchema: sendFeedbackInputSchema,
      outputSchema: apiResponseSchema,
      annotations: {
        title: "Send Feedback",
        readOnlyHint: false,
        destructiveHint: false,
        // Codex's default mode asks first only when destructiveHint or openWorldHint
        // isn't false, and users approve each send.
        openWorldHint: true,
        idempotentHint: false,
      },
    },
    async (input) =>
      asStructured(
        await sendFeedback(
          getToken(),
          sendFeedbackInputSchema.parse(input),
          dependencies,
        ),
      ),
  );
  server.registerTool(
    "enrichPerson",
    {
      title: "Enrich Person",
      description: TOOL_DESCRIPTIONS.enrichPerson,
      inputSchema: enrichPersonInputSchema,
      outputSchema: apiResponseSchema,
      annotations: {
        title: "Enrich Person",
        // Starts a paid lookup job; Codex's default mode doesn't ask first when this is true.
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async (input) =>
      asStructured(
        await enrichPerson(enrichPersonInputSchema.parse(input), {
          token: getToken(),
          ...dependencies,
        }),
      ),
  );
  server.registerTool(
    "enrichCompany",
    {
      title: "Enrich Company",
      description: TOOL_DESCRIPTIONS.enrichCompany,
      inputSchema: enrichCompanyInputSchema,
      outputSchema: apiResponseSchema,
      annotations: {
        title: "Enrich Company",
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async (input) =>
      asStructured(
        await enrichCompany(enrichCompanyInputSchema.parse(input), {
          token: getToken(),
          ...dependencies,
        }),
      ),
  );
}
