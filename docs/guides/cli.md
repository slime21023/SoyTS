# Develop and build with the CLI

`@soyts/cli` provides the `soyts` command. It needs Bun.

```sh
soyts dev <entry> [--openapi <entry>]
soyts build <entry> [--outfile <path>] [--openapi <entry>]
soyts openapi <entry> [--check]
```

For `soyts openapi` and the `--openapi` option, see [Generate the file](openapi.md#generate-the-file).

## Develop

`soyts dev src/main.ts` checks types, starts your service, and restarts it when a file changes. If there's a type error, the service starts once you fix it. Before a restart, the old process gets `SIGTERM` and shuts down cleanly.

It runs only on Bun. For a Node.js entry, use `node --watch`.

## Build an executable

`soyts build src/main.ts` compiles your app and Bun into one file, `dist/app` by default. The server you deploy it to doesn't need Bun or your source code.

- Build on the platform you deploy to. A Linux executable has to be built on Linux.
- The executable doesn't read `.env` files.

## Fix build errors

An executable can't load code dynamically at runtime. Bun only warns about this. `soyts build` treats it as an error and deletes the executable. This also applies to code in your dependencies, and `soyts dev` doesn't catch it.

| Code | Cause | Fix |
| --- | --- | --- |
| `TS100064` | The path of an `import()` or `require()` isn't a constant | Import the module with a fixed path |
| `TS100082` | The build can't tell which file a `new Worker()` starts from | Give it a fixed path |
