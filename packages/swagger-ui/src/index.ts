import styles from "swagger-ui-dist/swagger-ui.css" with { type: "text" };
import bundle from "swagger-ui-dist/swagger-ui-bundle.js" with { type: "text" };

/**
 * 顯示 OpenAPI 文件的網頁，可以登入並試打 API。回傳一般的 handler，路徑由 app 決定。
 * 文件和 Swagger UI 都內嵌在網頁裡，不會從其他網站載入檔案。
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
        // 網頁可以送出請求，不讓其他網站嵌入後誘導使用者點擊。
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

/** 避免內容提早結束 script 標籤。這些字只會出現在字串和正規表示式裡，跳脫後意義不變。 */
function escapeScript(code: string): string {
  return code.replace(/<(?=!--|\/?script)/gi, "\\x3c");
}
