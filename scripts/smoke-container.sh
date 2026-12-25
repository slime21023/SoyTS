#!/usr/bin/env bash
# Builds the example image, starts it, sends SIGTERM, and checks that it keeps serving during the
# delay and exits cleanly.
set -euo pipefail
cd "$(dirname "$0")/.."

image=soyts-example
name=soyts-smoke
port=${SMOKE_PORT:-3917}
url="http://127.0.0.1:$port/health"

docker build -f examples/basic/Dockerfile --build-arg "BUN_VERSION=$(cat .bun-version)" -t "$image" .

trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT
docker run -d --name "$name" -p "127.0.0.1:$port:3000" -e SHUTDOWN_DELAY_MS=3000 "$image" >/dev/null

for _ in $(seq 1 50); do
  curl -fsS "$url" >/dev/null 2>&1 && break
  sleep 0.2
done
curl -fsS "$url" >/dev/null

docker kill --signal TERM "$name" >/dev/null
sleep 1
echo "Response during the delay: $(curl -fsS "$url")"

code=$(docker wait "$name")
docker logs "$name" 2>&1 | tail -3
echo "Exit code: $code"
test "$code" = 0
