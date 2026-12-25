import { expect, test } from "bun:test";
import { swaggerUi } from "../src/index.ts";

test("returns the complete page every time, and loads no files from other sites", async () => {
  const page = swaggerUi({ info: { title: "訂單" } });
  for (const response of [page(), page()]) {
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    const loaded: string[] = [];
    const title: string[] = [];
    await new HTMLRewriter()
      .on("title", { text: ({ text }) => void title.push(text) })
      .on("[src], link", {
        element: (tag) =>
          void loaded.push(tag.getAttribute("src") ?? tag.getAttribute("href") ?? ""),
      })
      .transform(response)
      .text();
    expect(title.join("")).toBe("訂單");
    expect(loaded).toEqual(["data:,"]);
  }
});

test("the content of the document never becomes HTML or code", async () => {
  const text = "</script><!--<script>alert(1)</script></title><b>&";
  const document = { info: { title: text }, paths: { [text]: {} } };
  const scripts: string[][] = [];
  const html = await swaggerUi(document)().text();
  let bold = 0;
  await new HTMLRewriter()
    .on("b", { element: () => void bold++ })
    .on("script", {
      element: () => void scripts.push([]),
      text: ({ text }) => void scripts.at(-1)?.push(text),
    })
    .transform(new Response(html))
    .text();
  expect(bold).toBe(0);
  expect(scripts).toHaveLength(3);
  expect(JSON.parse(scripts[0]?.join("") ?? "")).toEqual(document);
  // With an unescaped <!--, browsers can't find the end of the script.
  expect(html.slice(html.indexOf("<body>"))).not.toContain("<!--");
});
