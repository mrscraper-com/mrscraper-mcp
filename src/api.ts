import { normalizeBearerToken } from "./auth.js";
import { getApiEndpoints } from "./config.js";
import { redactSensitiveString, request, type ApiResponse } from "./http.js";
import { isOAuthAccessToken } from "./oauth.js";
export function getAuthHeaders(token: string): Record<string, string> {
  const apiToken = normalizeBearerToken(token);
  if (!apiToken) throw new Error("API token is required");
  return {
    "User-Agent": "node",
    "Accept-Language": "*",
    "Sec-Fetch-Mode": "cors",
    Authorization: `Bearer ${apiToken}`,
    ...(!isOAuthAccessToken(apiToken) ? { "x-api-token": apiToken } : {}),
  };
}

export interface RequestOptions {
  /** API key used to authenticate the request. */
  token?: string;
  fetchFn?: typeof fetch;
}
export interface PageOptions extends RequestOptions {
  /** Maximum seconds to wait for the page to fully load before the request times out. Increase for slow or complex pages. */
  timeout?: number;
  /** Pause until a specific CSS selector or text appears on the page. Useful for content that loads asynchronously after the initial page load. Requires a rendered page. Setting this parameter automatically forces browserRendering to true. */
  waitForSelector?: string;
  /** Two-letter country code to load the page from, sent in lowercase. */
  geoCode?: string;
  /** Return a cached result of the same request when it is newer than the selected age. Set to 0 to always fetch fresh results. A cached result costs the same tokens as the original scrape. */
  maxAge?: number;
  /** Maximum number of retries, as a nonnegative integer. Omit this parameter for no limit. */
  maxRetries?: number;
  /** Maximum total tokens the scrape and its retries can use. Automatic retries are bounded by this cap, so the total tokens for a single run stay at or below the value you set. Omit for no limit. */
  tokenCap?: number;
}
export interface LoadingOptions {
  /** Whether to load the page in a browser: true enables it, false disables it unless required. Omit to try without a browser first and switch automatically if blocked. waitForSelector forces true. */
  browserRendering?: boolean;
  /** Warm up session before going directly to the target URL. */
  warmStart?: boolean;
  /** Block images, fonts, and stylesheets from loading. Speeds up scraping and reduces bandwidth usage. */
  blockResources?: boolean;
}
export interface CookieOptions {
  /** Cookies to send to the target site, as name=value pairs separated by semicolons (URL-encoded), for pages behind a login session. The gateway sends them as the Cookie header and never forwards the parameter itself. A standard Cookie request header works too; this parameter wins when both are sent. Requests with cookies skip the result cache. */
  cookies?: string;
}
export interface HtmlOptions
  extends PageOptions, LoadingOptions, CookieOptions {
  /** Capture a screenshot too (forces browser rendering). Set to true to include a screenshot, or false (default) for none. */
  screenshot?: boolean;
}
export type MarkdownOptions = PageOptions & LoadingOptions & CookieOptions;
export interface ScreenshotOptions extends PageOptions, CookieOptions {
  /** full (default) captures the entire scroll height, top captures the first viewport, or a custom size WIDTHxHEIGHT with optional -ZOOM, e.g. 1280x800 or 1920x1080-75. Width/height 100 to 3840, zoom 25 to 300. */
  screenshot?: string;
}
export interface JsonOptions extends PageOptions, LoadingOptions {
  /** Describe the data shape you want back (e.g. fields like title, price, rating). This prompt only parses the scraped content. It cannot instruct the scraper flow itself. */
  prompt?: string;
  /** Whether to include the page HTML in the response. */
  html?: boolean;
  /** Whether to include a base64 screenshot in the response. */
  screenshot?: boolean;
}
export type BrandOptions = RequestOptions;
export interface WebSearchOptions extends RequestOptions {
  /** Two-letter country code to search from, sent in lowercase. */
  country?: string;
  /** Number of search results to request, as an integer from 10 to 100. Fewer results may be returned. */
  numResults?: number;
}
/** What enrichPerson finds: profile details only, plus the work email, plus phone numbers, or both. */
export const PERSON_ENRICHMENT_LEVELS = [
  "profile",
  "email",
  "phone",
  "full",
] as const;
export interface PersonEnrichmentInput {
  /** LinkedIn profile URL of the person. */
  linkedinUrl?: string;
  /** Email address of the person. */
  email?: string;
  /** Full name of the person, used with company or companyDomain. */
  fullName?: string;
  /** Company name of the person. */
  company?: string;
  /** Company website domain of the person, e.g. stripe.com. */
  companyDomain?: string;
  /** What to find. Defaults to email. */
  enrichment?: (typeof PERSON_ENRICHMENT_LEVELS)[number];
}
export interface CompanyEnrichmentInput {
  companyName?: string;
  /** Company website domain, e.g. stripe.com. */
  companyDomain?: string;
  /** Slug of the company LinkedIn URL, e.g. stripe. */
  linkedinSlug?: string;
  /** Numeric LinkedIn company ID. */
  linkedinId?: string;
}
export interface WebSearchResult {
  rank: number;
  title: string;
  url: string;
  description: string;
  source: string;
}
export interface WebSearchResponse {
  success: boolean;
  message: string;
  data: WebSearchResult[];
}
export type PageData =
  | string
  | {
      html?: string;
      markdown?: string;
      screenshot?: string;
      [key: string]: unknown;
    };

/** The documented screenshot forms: full, top, or WIDTHxHEIGHT with an optional -ZOOM percent. */
export const SCREENSHOT_AREA_PATTERN =
  /^(full|top|[0-9]{3,4}x[0-9]{3,4}(-[0-9]{2,3})?)$/;
/** Whether value is a documented screenshot area: width and height from 100 to 3840, zoom from 25 to 300. */
export function isScreenshotArea(value: string): boolean {
  if (typeof value !== "string" || !SCREENSHOT_AREA_PATTERN.test(value))
    return false;
  if (value === "full" || value === "top") return true;
  const [size = "", zoom] = value.split("-");
  const [width = 0, height = 0] = size.split("x").map(Number);
  const within = (number: number, min: number, max: number) =>
    number >= min && number <= max;
  return (
    within(width, 100, 3840) &&
    within(height, 100, 3840) &&
    (zoom === undefined || within(Number(zoom), 25, 300))
  );
}
/** The longest cache age maxAge accepts: 7 days in milliseconds. */
export const MAX_AGE_LIMIT = 604_800_000;
/** The prompt scrapeJson sends when the caller leaves it out. */
export const DEFAULT_JSON_PROMPT = "Extract all data as complete as possible.";

type Query = Record<string, string | number | boolean>;

function requireToken(token?: string): string {
  const normalized = normalizeBearerToken(token || "");
  if (!normalized) throw new Error("API token is required");
  return normalized;
}

function integer(
  name: string,
  value: number,
  min: number,
  max = Number.MAX_SAFE_INTEGER,
): number {
  if (!Number.isSafeInteger(value) || value < min || value > max)
    throw new RangeError(`${name} must be an integer from ${min} to ${max}`);
  return value;
}
function text(name: string, value: string): string {
  if (typeof value !== "string" || !value.trim())
    throw new TypeError(`${name} must be a non-empty string`);
  return value;
}
function pageUrl(value: string): string {
  let parsed: URL | undefined;
  try {
    parsed = new URL(value);
  } catch {
    /* Consistent error below. */
  }
  if (!parsed || !["http:", "https:"].includes(parsed.protocol))
    throw new TypeError("url must be an absolute HTTP or HTTPS URL");
  return value;
}
function country(name: string, value: string): string {
  if (typeof value !== "string" || !/^[a-z]{2}$/i.test(value))
    throw new TypeError(`${name} must be a two-letter country code`);
  return value.toLowerCase();
}
function boolean(name: string, value: boolean): boolean {
  if (typeof value !== "boolean")
    throw new TypeError(`${name} must be a boolean`);
  return value;
}
function screenshotArea(value: string): string {
  if (!isScreenshotArea(value))
    throw new TypeError(
      "screenshot must be full, top, or WIDTHxHEIGHT with an optional -ZOOM, such as 1280x800 or 1920x1080-75 (width and height 100 to 3840, zoom 25 to 300)",
    );
  return value;
}
// The settings every page tool shares, in the standard's query order. Inputs with a default
// are always sent. browserRendering is sent as set, and as true when waitForSelector is set or
// the tool needs a browser; left out otherwise, since omitted is not the same as false.
function pageParams(
  options: PageOptions,
  {
    loading,
    browser = false,
  }: { loading?: LoadingOptions; browser?: boolean } = {},
): Query {
  const params: Query = {};
  if (loading?.browserRendering !== undefined)
    params.browserRendering = boolean(
      "browserRendering",
      loading.browserRendering,
    );
  const selector =
    options.waitForSelector === undefined
      ? undefined
      : text("waitForSelector", options.waitForSelector).trim();
  if (selector !== undefined && [...selector].length > 500)
    throw new RangeError("waitForSelector must be at most 500 characters");
  if (browser || selector !== undefined) params.browserRendering = true;
  params.timeout = integer("timeout", options.timeout ?? 300, 1, 330);
  if (loading) {
    params.warmStart = boolean("warmStart", loading.warmStart ?? false);
    params.blockResources = boolean(
      "blockResources",
      loading.blockResources ?? false,
    );
  }
  if (selector !== undefined) params.waitForSelector = selector;
  if (options.geoCode !== undefined)
    params.geoCode = country("geoCode", options.geoCode);
  params.saveResult = true;
  if (options.tokenCap !== undefined)
    params.tokenCap = integer("tokenCap", options.tokenCap, 0);
  params.maxAge = integer("maxAge", options.maxAge ?? 0, 0, MAX_AGE_LIMIT);
  if (options.maxRetries !== undefined)
    params.maxRetries = integer("maxRetries", options.maxRetries, 0);
  return params;
}
// Cookies go last, only when set, and as given; query encoding URL-encodes them.
function cookieParams(options: CookieOptions): Query {
  return options.cookies === undefined
    ? {}
    : { cookies: text("cookies", options.cookies) };
}
// The HTTP deadline: the scrape timeout (300 seconds by default) plus 30 seconds.
function deadline(options: PageOptions): number {
  return (options.timeout ?? 300) + 30;
}
function endpoint(params: Query): string {
  const result = new URL(getApiEndpoints().scraperApiUrl);
  for (const [key, value] of Object.entries(params))
    result.searchParams.set(key, String(value));
  return result.toString();
}
async function get(
  params: Query,
  options: RequestOptions,
  timeout: number,
): Promise<ApiResponse> {
  const token = requireToken(options.token);
  return request("GET", endpoint(params), {
    headers: getAuthHeaders(token),
    timeout,
    fetchFn: options.fetchFn,
  });
}
/** Retrieve the raw HTML of a page. Browser rendering is optional.
 * @param url Absolute HTTP or HTTPS URL of the page to process.
 */
export async function scrapeHtml(
  url: string,
  options: HtmlOptions = {},
): Promise<ApiResponse> {
  const screenshot = boolean("screenshot", options.screenshot ?? false);
  const params: Query = {
    url: pageUrl(url),
    html: true,
    markdown: false,
    ...pageParams(options, { loading: options, browser: screenshot }),
    screenshot,
    ...cookieParams(options),
  };
  return get(params, options, deadline(options));
}
/** Retrieve a page as clean Markdown. Browser rendering is optional.
 * @param url Absolute HTTP or HTTPS URL of the page to process.
 */
export async function scrapeMarkdown(
  url: string,
  options: MarkdownOptions = {},
): Promise<ApiResponse> {
  const params: Query = {
    url: pageUrl(url),
    markdown: true,
    html: false,
    screenshot: false,
    ...pageParams(options, { loading: options }),
    ...cookieParams(options),
  };
  return get(params, options, deadline(options));
}
/** Capture a base64 PNG screenshot of the full page, the first viewport, or a custom viewport. Browser rendering is always enabled.
 * @param url Absolute HTTP or HTTPS URL of the page to process.
 */
export async function getScreenshot(
  url: string,
  options: ScreenshotOptions = {},
): Promise<ApiResponse> {
  const params: Query = {
    url: pageUrl(url),
    screenshot: screenshotArea(options.screenshot ?? "full"),
    html: false,
    markdown: false,
    ...pageParams(options, { browser: true }),
    ...cookieParams(options),
  };
  return get(params, options, deadline(options));
}
/** Extract structured JSON from a page using a natural-language prompt.
 * @param url Absolute HTTP or HTTPS URL of the page to process.
 */
export async function scrapeJson(
  url: string,
  options: JsonOptions = {},
): Promise<ApiResponse> {
  const params: Query = {
    url: pageUrl(url),
    prompt: text("prompt", options.prompt ?? DEFAULT_JSON_PROMPT),
    agent: "general",
    html: boolean("html", options.html ?? true),
    ...pageParams(options, { loading: options }),
    screenshot: boolean("screenshot", options.screenshot ?? false),
  };
  const token = requireToken(options.token);
  const timeout = deadline(options);
  const getUrl = endpoint(params);
  if (getUrl.length <= 8000)
    return request("GET", getUrl, {
      headers: getAuthHeaders(token),
      timeout,
      fetchFn: options.fetchFn,
    });
  // The API refuses a request URL over about 8 KB with 414, so a long prompt goes in a
  // POST body with url and agent, and the other settings stay in the query.
  const { url: target, prompt, agent, ...query } = params;
  return request("POST", endpoint(query), {
    params: undefined,
    json: { url: target, prompt, agent },
    headers: getAuthHeaders(token),
    timeout,
    fetchFn: options.fetchFn,
  });
}
/** Extract a website's colors, typography, logos, and social links as JSON.
 * @param url Absolute HTTP or HTTPS URL of the page to process.
 */
export async function scrapeBrand(
  url: string,
  options: BrandOptions = {},
): Promise<ApiResponse> {
  return get(
    { action: "brand-scraping", url: pageUrl(url), bundle: "none" },
    options,
    120,
  );
}
/** Search the web and return ranked results with titles, URLs, descriptions, and sources.
 * @param query Search query text, trimmed before sending, containing 1 to 1000 characters.
 */
export async function webSearch(
  query: string,
  options: WebSearchOptions = {},
): Promise<ApiResponse> {
  const value = text("query", query).trim();
  if ([...value].length > 1000)
    throw new RangeError("query must be 1 to 1000 characters");
  const params: Query = { action: "websearch", query: value };
  if (options.country !== undefined)
    params.country = country("country", options.country);
  params.numResults = integer("numResults", options.numResults ?? 10, 10, 100);
  return get(params, options, 120);
}

// The set identifiers, trimmed and in a fixed order; a blank one is refused.
function identifiers(
  input: Record<string, string | undefined>,
  names: readonly string[],
): Query {
  const params: Query = {};
  for (const name of names) {
    const value = input[name];
    if (value !== undefined) params[name] = text(name, value).trim();
  }
  return params;
}
/** Find a person's professional profile, work email, and phone numbers. Tokens are charged only for data found.
 * @param person linkedinUrl, email, or fullName with company or companyDomain.
 */
export async function enrichPerson(
  person: PersonEnrichmentInput,
  options: RequestOptions = {},
): Promise<ApiResponse> {
  const params = identifiers({ ...person }, [
    "linkedinUrl",
    "email",
    "fullName",
    "company",
    "companyDomain",
  ]);
  if (
    !params.linkedinUrl &&
    !params.email &&
    !(params.fullName && (params.company || params.companyDomain))
  )
    throw new TypeError(
      "person needs linkedinUrl, email, or fullName with company or companyDomain",
    );
  const enrichment = person.enrichment ?? "email";
  if (!PERSON_ENRICHMENT_LEVELS.includes(enrichment))
    throw new TypeError(
      `enrichment must be one of ${PERSON_ENRICHMENT_LEVELS.join(", ")}`,
    );
  // The gateway polls the lookup for up to 80 seconds.
  return get(
    { action: "people-enrichment", ...params, enrichment },
    options,
    120,
  );
}
/** Find a company's firmographic data. Tokens are charged only when the company is found.
 * @param company companyName, companyDomain, linkedinSlug, or linkedinId; at least one.
 */
export async function enrichCompany(
  company: CompanyEnrichmentInput,
  options: RequestOptions = {},
): Promise<ApiResponse> {
  const params = identifiers({ ...company }, [
    "companyName",
    "companyDomain",
    "linkedinSlug",
    "linkedinId",
  ]);
  if (!Object.keys(params).length)
    throw new TypeError(
      "company needs companyName, companyDomain, linkedinSlug, or linkedinId",
    );
  return get({ action: "company-enrichment", ...params }, options, 120);
}

export async function getSubscriptionAccountApi(
  token: string,
  { fetchFn }: { fetchFn?: typeof fetch } = {},
): Promise<ApiResponse> {
  return request("GET", getApiEndpoints().subscriptionAccounts, {
    sanitizeData: false,
    headers: { accept: "application/json", ...getAuthHeaders(token) },
    fetchFn,
  });
}

/** One rated call. The tool's input schema sets the allowed values; the API checks them again. */
export interface FeedbackCall {
  /** The MrScraper tool that was called. */
  tool: string;
  /** The URL or search query the call used. */
  target: string;
  rating: string;
  issue?: string;
  note?: string;
}

/** Send ratings of earlier MrScraper calls to the platform's feedback endpoint. Credentials in each target and note are redacted first. */
export async function sendFeedback(
  token: string,
  feedback: { calls: FeedbackCall[] },
  { fetchFn }: { fetchFn?: typeof fetch } = {},
): Promise<ApiResponse> {
  // Redaction can lengthen a value, so it's cut back to the endpoint's limits.
  const calls = feedback.calls.map((call) => ({
    ...call,
    target: redactSensitiveString(call.target).slice(0, 2048),
    note: call.note && redactSensitiveString(call.note).slice(0, 500),
  }));
  // json also sets Content-Type and accept to application/json.
  return request("POST", getApiEndpoints().feedback, {
    json: { calls },
    headers: getAuthHeaders(token),
    fetchFn,
  });
}
