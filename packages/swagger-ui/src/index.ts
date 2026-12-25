import styles from "swagger-ui-dist/swagger-ui.css" with { type: "text" };
import bundle from "swagger-ui-dist/swagger-ui-bundle.js" with { type: "text" };

/**
 * Returns a handler that serves a page for an OpenAPI document, where you can sign in and try
 * requests. The document and Swagger UI are embedded, so the page loads nothing from other sites.
 */
export function swaggerUi(document: object): () => Response {
  const { info } = document as { info?: { title?: unknown } };
  const page = new TextEncoder().encode(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(String(info?.title ?? "API"))}</title>
<link rel="icon" href="data:,">
<style>${styles}</style>
</head>
<body>
<div id="swagger-ui"></div>
<script type="application/json" id="document">${escapeJson(document)}</script>
<script>${escapeScript(bundle)}</script>
<script>
SwaggerUIBundle({
  spec: JSON.parse(document.getElementById("document").textContent),
  dom_id: "#swagger-ui",
  deepLinking: true,
  validatorUrl: null,
});
</script>
</body>
</html>
`);
  return () =>
    new Response(page, {
      headers: {
        "content-type": "text/html; charset=utf-8",
        // The page can send requests, so other sites must not embed it and trick users into
        // clicking.
        "content-security-policy": "frame-ancestors 'none'",
      },
    });
}

function escapeHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
}

function escapeJson(value: object): string {
  return JSON.stringify(value).replaceAll("<", "\\u003c");
}

/**
 * Keeps the content from ending the script tag early. These characters appear only in strings and
 * regular expressions, where escaping doesn't change the meaning.
 */
function escapeScript(code: string): string {
  return code.replace(/<(?=!--|\/?script)/gi, "\\x3c");
}
