# 在 repo 根目錄建置：docker build -f examples/basic/Dockerfile .
ARG BUN_VERSION=1.5.0

FROM oven/bun:${BUN_VERSION} AS build
WORKDIR /src
COPY . .
RUN bun install --frozen-lockfile
RUN bun run build -- --filter=@soyts/example-basic

# 執行檔已包含 Bun，只需要 C/C++ 執行期函式庫。
FROM gcr.io/distroless/cc-debian12:nonroot
COPY --from=build /src/examples/basic/dist/basic /app
EXPOSE 3000
# exec 形式，程序才收得到 SIGTERM。
ENTRYPOINT ["/app"]
