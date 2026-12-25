import { defineConfig } from "vitepress";

const repository = "https://github.com/slime21023/SoyTS";

export default defineConfig({
  title: "SoyTS",
  description: "A backend framework for TypeScript on Bun and Node.js",
  cleanUrls: true,
  srcExclude: ["scripts/**"],
  markdown: {
    config(md) {
      const fence = md.renderer.rules.fence;
      md.renderer.rules.fence = (tokens, index, ...rest) => {
        const token = tokens[index];
        if (token?.info.trim() === "mermaid") {
          return `<MermaidDiagram code="${encodeURIComponent(token.content)}" />`;
        }
        return fence?.(tokens, index, ...rest) ?? "";
      };
    },
  },
  themeConfig: {
    nav: [
      { text: "Get started", link: "/getting-started" },
      { text: "Guides", link: "/guides/routes" },
      { text: "Architecture", link: "/architecture" },
    ],
    sidebar: [
      {
        text: "Introduction",
        items: [
          { text: "Get started", link: "/getting-started" },
          { text: "Architecture", link: "/architecture" },
        ],
      },
      {
        text: "Handle requests",
        items: [
          { text: "Declare routes", link: "/guides/routes" },
          { text: "Validate requests", link: "/guides/validation" },
          { text: "Accept forms and files", link: "/guides/forms-and-uploads" },
          { text: "Protect routes", link: "/guides/guards" },
          { text: "Wrap requests", link: "/guides/wraps" },
          { text: "Return responses and errors", link: "/guides/responses" },
          { text: "Allow other origins", link: "/guides/cors" },
        ],
      },
      {
        text: "Send live updates",
        items: [
          { text: "Stream events", link: "/guides/server-sent-events" },
          { text: "Use WebSocket", link: "/guides/websocket" },
        ],
      },
      {
        text: "Build a service",
        items: [
          { text: "Configure and start a service", link: "/guides/services" },
          { text: "Run scheduled jobs", link: "/guides/scheduled-jobs" },
          { text: "Generate OpenAPI documents", link: "/guides/openapi" },
          { text: "Test your app", link: "/guides/testing" },
          { text: "Develop and build with the CLI", link: "/guides/cli" },
        ],
      },
      {
        text: "Run in production",
        items: [
          { text: "Deploy in containers", link: "/guides/deployment" },
          { text: "Log and trace requests", link: "/guides/observability" },
          { text: "Run on Cloudflare Workers", link: "/guides/workers" },
        ],
      },
      {
        text: "Work on SoyTS",
        items: [
          { text: "Packages", link: "/contributing/packages" },
          { text: "Write an adapter", link: "/contributing/adapters" },
        ],
      },
    ],
    search: { provider: "local" },
    socialLinks: [{ icon: "github", link: repository }],
    outline: [2, 3],
  },
});
