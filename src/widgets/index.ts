import type { McpServer } from "@modelcontextprotocol/server";

import { WIDGET_BUNDLES, WIDGET_STYLES } from "./bundles.generated.js";

export const WIDGET_MIME_TYPE = "text/html;profile=mcp-app";

interface WidgetDefinition {
  bundle: string;

  uri: string;
  title: string;
  description: string;
}

export const WIDGETS = {
  webSearch: {
    bundle: "serp",
    uri: "ui://mrscraper/serp/v2.html",
    title: "Search results",
    description: "Web search results with titles, links, and snippets.",
  },
  status: {
    bundle: "status",
    uri: "ui://mrscraper/status/v1.html",
    title: "Account status",
    description: "MrScraper subscription plan and token usage.",
  },
} satisfies Record<string, WidgetDefinition>;

export type WidgetName = keyof typeof WIDGETS;

export function widgetHtml(name: WidgetName): string {
  const bundle = WIDGET_BUNDLES[WIDGETS[name].bundle] ?? "";
  return (
    `<style>${WIDGET_STYLES}</style>` +
    `<div id="mrscraper-root"></div>` +
    `<script type="module">${bundle.replace(/<\/script/gi, "<\\/script")}</script>`
  );
}

// Status lines ChatGPT shows while a widget tool runs and when it finishes.
export interface InvocationStatus {
  invoking: string;
  invoked: string;
}

// Links a tool to its widget for MCP Apps hosts (ui.resourceUri) and ChatGPT
// (openai/outputTemplate). The openai/toolInvocation/* keys are added only when
// a status is given: their names have a second "/", which the MCP _meta key
// format does not allow, and strict clients such as Microsoft Agent Framework
// refuse the whole tool list over them. Only ChatGPT and Codex sign-ins get them.
export function widgetMeta(
  name: WidgetName,
  status?: InvocationStatus,
): Record<string, unknown> {
  const { uri } = WIDGETS[name];
  return {
    ui: { resourceUri: uri },
    "openai/outputTemplate": uri,
    ...(status && {
      "openai/toolInvocation/invoking": status.invoking,
      "openai/toolInvocation/invoked": status.invoked,
    }),
  };
}

export function registerWidgets(server: McpServer): void {
  for (const [name, definition] of Object.entries(WIDGETS)) {
    server.registerResource(
      definition.bundle,
      definition.uri,
      {
        title: definition.title,
        description: definition.description,
        mimeType: WIDGET_MIME_TYPE,
      },
      async (uri) => ({
        contents: [
          {
            uri: uri.href,
            mimeType: WIDGET_MIME_TYPE,
            text: widgetHtml(name as WidgetName),
            _meta: {
              ui: {
                prefersBorder: true,

                csp: { connectDomains: [], resourceDomains: [] },
              },
            },
          },
        ],
      }),
    );
  }
}
