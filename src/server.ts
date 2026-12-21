import {
  McpServer,
  type McpRequestContext,
  type McpServerFactory,
} from "@modelcontextprotocol/server";

import { resolveApiToken } from "./auth.js";
import {
  CHATGPT_SERVER_INSTRUCTIONS,
  registerChatgptTools,
} from "./chatgpt-tools.js";
import {
  CLAUDE_OAUTH_CLIENT_PREFIX,
  OPENAI_OAUTH_CLIENT_PREFIX,
  VERSION,
} from "./config.js";
import { registerTools, type ToolDependencies } from "./tools.js";
import { registerWidgets } from "./widgets/index.js";

export const SERVER_INSTRUCTIONS =
  "MrScraper provides seven services. `status`: Return the raw account status API response without summarizing, redacting body fields, or adding calculated fields. `scrapeHtml`: Retrieve the raw HTML of a page. Browser rendering is optional. `scrapeMarkdown`: Retrieve a page as clean Markdown. Browser rendering is optional. `getScreenshot`: Capture a base64 PNG screenshot of the full page, the first viewport, or a custom viewport. Browser rendering is always enabled. `scrapeBrand`: Extract a website's colors, typography, logos, and social links as JSON. `scrapeJson`: Extract structured JSON from a page using a natural-language prompt. `webSearch`: Search the web and return ranked results with titles, URLs, descriptions, and sources. Scraping and search consume quota and require scrape:read. Tools authenticate through the MCP connection and do not accept tokens as arguments.";

export interface ServerFactoryOptions extends ToolDependencies {
  resolveToken?: (context: McpRequestContext) => string;
}

export function createMrscraperServer(
  context: McpRequestContext,
  options: ServerFactoryOptions = {},
): McpServer {
  const clientId = context.authInfo?.clientId;
  // ChatGPT and Codex sign-ins keep the 0.6.2 tools for now (see chatgpt-tools.ts).
  const chatgpt = clientId?.startsWith(OPENAI_OAUTH_CLIENT_PREFIX);
  const server = new McpServer(
    { name: "MrScraper MCP Server", version: VERSION },
    {
      instructions: chatgpt ? CHATGPT_SERVER_INSTRUCTIONS : SERVER_INSTRUCTIONS,
    },
  );
  const getToken = () => (options.resolveToken || resolveApiToken)(context);
  if (chatgpt) registerChatgptTools(server, getToken, options);
  else
    registerTools(
      server,
      getToken,
      options,
      clientId?.startsWith(CLAUDE_OAUTH_CLIENT_PREFIX) ? "claude" : "default",
    );
  registerWidgets(server);
  return server;
}

export function createServerFactory(
  options: ServerFactoryOptions = {},
): McpServerFactory {
  return (context) => createMrscraperServer(context, options);
}
