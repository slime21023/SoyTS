import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { main } from "../src/index.ts";

// 放在套件裡才解析得到 @types/bun；不放在 test/ 下，避免被型別檢查掃到。
const root = join(import.meta.dir, "..", ".dev-test");
let directory: string;

beforeAll(async () => {
  await mkdir(root, { recursive: true });
  directory = await mkdtemp(join(root, "app-"));
  await Bun.write(join(directory, "package.json"), '{ "type": "module" }');
  await Bun.write(
    join(directory, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "esnext",
        module: "nodenext",
        strict: true,
        types: ["bun"],
        noEmit: true,
        allowImportingTsExtensions: true,
      },
      files: ["main.ts"],
    }),
  );
  await setMessage('"v1"');
  await Bun.write(
    join(directory, "main.ts"),
    `import { message } from "./message.ts";
const server = Bun.serve({
  port: 0,
  fetch: (request) => {
    if (new URL(request.url).pathname === "/exit") setTimeout(() => process.exit(0), 50);
    return new Response(message);
  },
});
process.on("SIGTERM", () => {
  console.log("closing", message);
  process.exit(0);
});
// 測試中途失敗時不要留下程序。
setTimeout(() => process.exit(1), 60_000).unref();
console.log("up", server.url.href);
`,
  );
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

function setMessage(expression: string) {
  return Bun.write(
    join(directory, "message.ts"),
    `export const message: string = ${expression};\n`,
  );
}

test("存檔就重啟，型別錯誤時不執行，修好後恢復", async () => {
  const runner = `import { main } from ${JSON.stringify(join(import.meta.dir, "..", "src", "index.ts"))};
process.exit(await main(["dev", "main.ts"]));`;
  const child = Bun.spawn([process.execPath, "-e", runner], {
    cwd: directory,
    stdout: "pipe",
    stderr: "pipe",
  });

  let output = "";
  const collect = async (stream: ReadableStream<Uint8Array>) => {
    for await (const chunk of stream) output += new TextDecoder().decode(chunk);
  };
  void collect(child.stdout);
  void collect(child.stderr);

  const waitFor = async (pattern: RegExp, from: number) => {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      const found = output.slice(from).match(pattern);
      if (found) return found;
      await Bun.sleep(50);
    }
    throw new Error(`等不到 ${pattern}，輸出：\n${output}`);
  };
  const started = async (from: number) => (await waitFor(/up (\S+)/, from))[1] as string;

  try {
    let url = await started(0);
    expect(await (await fetch(url)).text()).toBe("v1");

    let mark = output.length;
    await setMessage('"v2"');
    url = await started(mark);
    expect(output.slice(mark)).toContain("closing v1");
    expect(await (await fetch(url)).text()).toBe("v2");

    mark = output.length;
    await setMessage("3");
    await waitFor(/TS2322/, mark);
    await expect(fetch(url)).rejects.toThrow();

    mark = output.length;
    await setMessage('"v3"');
    url = await started(mark);
    expect(await (await fetch(`${url}exit`)).text()).toBe("v3");
    expect(await child.exited).toBe(0);
  } finally {
    child.kill();
  }
}, 90_000);

test("entry 不存在時直接結束", async () => {
  expect(await main(["dev", join(directory, "missing.ts")])).toBe(1);
});
