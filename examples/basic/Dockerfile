# Build from the root of the repository: docker build -f examples/basic/Dockerfile .
ARG BUN_VERSION=1.5.0

FROM oven/bun:${BUN_VERSION} AS build
WORKDIR /src
COPY . .
RUN bun install --frozen-lockfile
RUN bun run build -- --filter=@soyts/example-basic

# The executable contains Bun and needs only the C and C++ runtime libraries.
FROM gcr.io/distroless/cc-debian12:nonroot
COPY --from=build /src/examples/basic/dist/basic /app
EXPOSE 3000
# The exec form lets the process receive SIGTERM.
ENTRYPOINT ["/app"]
