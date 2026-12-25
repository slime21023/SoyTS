import { expect, test } from "bun:test";
import { createApp, routes, type StandardSchemaV1 } from "../src/index.ts";
import { send } from "../src/testing.ts";

const { post } = routes();

type Fields = Record<string, string | File | (string | File)[]>;
const fields: StandardSchemaV1<unknown, Fields> = {
  "~standard": {
    version: 1,
    vendor: "test",
    validate: (value) =>
      "bad" in (value as Fields)
        ? { issues: [{ message: "不接受 bad", path: ["bad"] }] }
        : { value: value as Fields },
  },
};

/** Writes the fields as JSON, with each file as [name, type, content]. */
async function describeFields({ form }: { form: Fields }) {
  const show = async (value: string | File) =>
    typeof value === "string" ? value : [value.name, value.type, await value.text()];
  const shown = Object.entries(form).map(async ([name, value]) => [
    name,
    Array.isArray(value) ? await Promise.all(value.map(show)) : await show(value),
  ]);
  return Response.json(Object.fromEntries(await Promise.all(shown)));
}

const upload = post("/", { maxBodyBytes: 4096 }).form(fields).handle(describeFields);

const formData = (...entries: [string, string | File][]) => {
  const data = new FormData();
  for (const [name, value] of entries) data.append(name, value);
  return data;
};
const file = (name: string, content: string) => new File([content], name, { type: "text/csv" });

const part = (disposition: string, content = "") =>
  `--X\r\nContent-Disposition: form-data; ${disposition}\r\n\r\n${content}\r\n`;
const sendRaw = (body: BodyInit, contentType = "multipart/form-data; boundary=X") =>
  createApp([upload]).fetch(
    new Request("http://localhost/", {
      method: "POST",
      headers: { "content-type": contentType },
      body,
    }),
  );

test("文字與檔案放進 c.form，重複的名稱是陣列", async () => {
  const body = formData(
    ["note", "hi"],
    ["one", file("報表.csv", "a,1")],
    ["many", file("a.csv", "a")],
    ["many", file("b.csv", "b")],
  );
  expect(await (await send(upload, { body })).json()).toEqual({
    note: "hi",
    one: ["報表.csv", "text/csv", "a,1"],
    many: [
      ["a.csv", "text/csv", "a"],
      ["b.csv", "text/csv", "b"],
    ],
  });
});

test("沒有選檔案的欄位視為沒有送出，有名稱的空檔案和空字串保留", async () => {
  const body = [
    part('name="none"; filename=""'),
    part('name="empty"; filename="a.txt"'),
    part('name="text"'),
    "--X--\r\n",
  ].join("");
  const received = await (await sendRaw(body)).json();
  expect(received).toMatchObject({ empty: ["a.txt", expect.any(String), ""], text: "" });
  expect(received).not.toHaveProperty("none");
});

test("不符合 schema 回 422", async () => {
  const response = await send(upload, { body: formData(["bad", "1"]) });
  expect(response.status).toBe(422);
  expect(await response.json()).toMatchObject({ errors: [{ path: ["bad"] }] });
});

test.each([
  ["沒有結尾", part('name="a"', "1")],
  ["不是 multipart", "hello"],
  ["空的 body", ""],
])("格式錯誤回 400：%s", async (_name, body) => {
  expect((await sendRaw(body)).status).toBe(400);
});

test("Content-Type 沒有 boundary 回 400，不是表單回 415", async () => {
  expect((await sendRaw("--X--\r\n", "multipart/form-data")).status).toBe(400);
  expect((await sendRaw("a=1", "text/plain")).status).toBe(415);
  expect((await send(upload, { body: {} })).status).toBe(415);
});

test("urlencoded 的欄位都是字串，重複的名稱是陣列", async () => {
  const type = "Application/X-WWW-Form-Urlencoded; charset=UTF-8";
  const response = await sendRaw("note=a+b%26%E4%B8%AD&many=1&many=2&empty=&flag&bad%=%zz", type);
  expect(await response.json()).toEqual({
    note: "a b&中",
    many: ["1", "2"],
    empty: "",
    flag: "",
    "bad%": "%zz",
  });
  expect(await (await sendRaw("", type)).json()).toEqual({});
});

test("urlencoded 不符合 schema 回 422，超過上限回 413", async () => {
  const status = async (fields: Record<string, string>) =>
    (await send(upload, { body: new URLSearchParams(fields) })).status;
  expect(await status({ ok: "1" })).toBe(200);
  expect(await status({ bad: "1" })).toBe(422);
  expect(await status({ a: "a".repeat(5000) })).toBe(413);
});

test("guard 可以先用 clone 讀原始內容，例如檢查 webhook 簽章", async () => {
  const seen: string[] = [];
  const route = post("/")
    .use(async (c) => void seen.push(await c.request.clone().text()))
    .form(fields)
    .handle(describeFields);
  const response = await send(route, { body: new URLSearchParams({ text: "a b" }) });
  expect(await response.json()).toEqual({ text: "a b" });
  expect(seen).toEqual(["text=a+b"]);
});

test("超過上限回 413，沒有 Content-Length 也一樣", async () => {
  const large = formData(["a", file("a.csv", "a".repeat(5000))]);
  expect((await send(upload, { body: large })).status).toBe(413);
  const stream = new Response(part('name="a"', "a".repeat(5000))).body as ReadableStream;
  expect((await sendRaw(stream)).status).toBe(413);
});

test("stream 檢查 Content-Type，交出還沒讀取的 body", async () => {
  const route = post("/", { maxBodyBytes: 8 })
    .stream("application/pdf", "Image/*")
    .handle(async (c) => new Response(await new Response(c.stream).text()));
  const status = async (content: string, type: string) =>
    (await send(route, { body: new Blob([content], { type }) })).status;
  expect(
    await (await send(route, { body: new Blob(["%PDF"], { type: "application/pdf" }) })).text(),
  ).toBe("%PDF");
  expect(await status("x", "image/png")).toBe(200);
  expect(await status("x", "imagex/png")).toBe(415);
  expect(await status("x", "")).toBe(415);
  expect(await status("123456789", "image/png")).toBe(413);

  const any = post("/")
    .stream("*/*")
    .handle(async (c) => new Response(await new Response(c.stream).text()));
  expect(await (await send(any)).text()).toBe("");
});

test("stream 的 Content-Type 寫錯時，宣告當下就報錯", () => {
  for (const type of ["pdf", "image/png; q=1", "*/png", ""]) {
    expect(() => post("/").stream(type)).toThrow(TypeError);
  }
});

test("一條路由只能宣告一個 body、form 或 stream", () => {
  expect(() => post("/both").body(fields).form(fields)).toThrow("POST /both");
  expect(() => post("/both").form(fields).stream("*/*")).toThrow(TypeError);
  expect(() => post("/twice").form(fields).form(fields)).toThrow(TypeError);
});

test("send 原樣送出 Blob", async () => {
  const raw = post("/").handle(
    async (c) => new Response(`${c.request.headers.get("content-type")} ${await c.request.text()}`),
  );
  const body = new Blob(["%PDF"], { type: "application/pdf" });
  expect(await (await send(raw, { body })).text()).toBe("application/pdf %PDF");
});

// Only for type checks. This never runs.
export function typeChecks() {
  post("/")
    .form(fields)
    // @ts-expect-error the route declares form, so there's no body
    .handle((c) => Response.json(c.body));
}
