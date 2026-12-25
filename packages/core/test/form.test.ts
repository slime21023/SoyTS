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
        ? { issues: [{ message: "bad isn't accepted", path: ["bad"] }] }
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

test("text and files go in c.form, and a repeated name is an array", async () => {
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

test("an empty file field counts as missing, but a named empty file and an empty string stay", async () => {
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

test("data that doesn't match the schema gets a 422", async () => {
  const response = await send(upload, { body: formData(["bad", "1"]) });
  expect(response.status).toBe(422);
  expect(await response.json()).toMatchObject({ errors: [{ path: ["bad"] }] });
});

test.each([
  ["no closing boundary", part('name="a"', "1")],
  ["not multipart", "hello"],
  ["empty body", ""],
])("a malformed form gets a 400: %s", async (_name, body) => {
  expect((await sendRaw(body)).status).toBe(400);
});

test("a Content-Type without a boundary gets a 400, and one that isn't a form a 415", async () => {
  expect((await sendRaw("--X--\r\n", "multipart/form-data")).status).toBe(400);
  expect((await sendRaw("a=1", "text/plain")).status).toBe(415);
  expect((await send(upload, { body: {} })).status).toBe(415);
});

test("urlencoded fields are strings, and a repeated name is an array", async () => {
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

test("urlencoded data gets a 422 if it doesn't match the schema and a 413 if it's too large", async () => {
  const status = async (fields: Record<string, string>) =>
    (await send(upload, { body: new URLSearchParams(fields) })).status;
  expect(await status({ ok: "1" })).toBe(200);
  expect(await status({ bad: "1" })).toBe(422);
  expect(await status({ a: "a".repeat(5000) })).toBe(413);
});

test("a guard can read the raw content from a clone first, such as to check a webhook signature", async () => {
  const seen: string[] = [];
  const route = post("/")
    .use(async (c) => void seen.push(await c.request.clone().text()))
    .form(fields)
    .handle(describeFields);
  const response = await send(route, { body: new URLSearchParams({ text: "a b" }) });
  expect(await response.json()).toEqual({ text: "a b" });
  expect(seen).toEqual(["text=a+b"]);
});

test("a body that's too large gets a 413, even without Content-Length", async () => {
  const large = formData(["a", file("a.csv", "a".repeat(5000))]);
  expect((await send(upload, { body: large })).status).toBe(413);
  const stream = new Response(part('name="a"', "a".repeat(5000))).body as ReadableStream;
  expect((await sendRaw(stream)).status).toBe(413);
});

test("stream checks the Content-Type and passes on the unread body", async () => {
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

test("an invalid Content-Type for stream throws at declaration", () => {
  for (const type of ["pdf", "image/png; q=1", "*/png", ""]) {
    expect(() => post("/").stream(type)).toThrow(TypeError);
  }
});

test("a route can declare only one of body, form, and stream", () => {
  expect(() => post("/both").body(fields).form(fields)).toThrow("POST /both");
  expect(() => post("/both").form(fields).stream("*/*")).toThrow(TypeError);
  expect(() => post("/twice").form(fields).form(fields)).toThrow(TypeError);
});

test("send sends a Blob as it is", async () => {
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
