# Deploy in containers

SoyTS is made for container platforms: one process per container, and more replicas when you need more capacity. It doesn't manage processes itself.

## Build an image

Start from the [Dockerfile of the basic example](https://github.com/slime21023/SoyTS/blob/master/examples/basic/Dockerfile). To try it, run this from the root of the repository:

```sh
docker build -f examples/basic/Dockerfile -t soyts-example .
```

The first stage compiles an executable, and the final image contains nothing else from your project.

- Use the exec form of `ENTRYPOINT`. If a shell starts your app, the app doesn't get `SIGTERM` and can't shut down cleanly.
- Pass configuration as environment variables. The executable doesn't read `.env` files.
- For health checks, add a normal route, such as `GET /health`.
- Replicas don't share memory. Keep shared state in a database or a similar service.

## Shut down without dropping requests

Set these in the object that `service.ts` returns:

| Setting | Default | Meaning |
| --- | --- | --- |
| `shutdownDelayMs` | 0 | How long to keep serving after the signal |
| `shutdownTimeoutMs` | 8000 | How long stopping may take after that |

Together, they must be shorter than the time your platform waits before it kills the process. `docker stop` waits 10 seconds by default. Kubernetes waits 30 seconds, set by `terminationGracePeriodSeconds`.

Kubernetes can still send new requests after `SIGTERM`, because it updates its routing separately. Set `shutdownDelayMs` to a few seconds to serve them.

Long connections end differently:

- WebSocket connections close with the code 1001. Reconnect in your frontend.
- Server-sent events from `events` end at once, and browsers reconnect to another replica.
- Other streams get three quarters of `shutdownTimeoutMs` to finish. Then they're cut.

## Run jobs on one replica

Every replica that has jobs enabled runs them. See [Run a job once across replicas](scheduled-jobs.md#run-a-job-once-across-replicas).

## Run behind a proxy

Behind a load balancer, CDN, or TLS proxy, your app sees the address of the proxy and `http` instead of the client's address and protocol. Restore them in `service.ts`:

```ts
app: behindProxy(createMyApp(deps), { hops: config.PROXY_HOPS }),
```

`hops` is the number of your own proxies that a request passes through. For a CDN in front of an ingress, it's 2. Don't count TCP load balancers that leave `X-Forwarded-For` alone. With 0, the headers are ignored.

- `c.clientAddress` is taken from `X-Forwarded-For`, counted from the right. Entries further left can be fake.
- The protocol of `request.url` is taken from `X-Forwarded-Proto`.
- If `X-Forwarded-For` has too few entries or the entry isn't an IP address, both headers are ignored. That happens, for example, when the platform calls a health check directly.

> [!WARNING]
> Clients can fake both values if they can reach your app without the proxy, or if `hops` is too high. Block direct access with a firewall or network policy. If `hops` is too low, you get the address of a proxy. After you deploy, send a request from outside and check `clientAddress` in the log.

Set up your proxies like this:

- Every proxy adds its client to `X-Forwarded-For`.
- The outermost proxy overwrites `X-Forwarded-Proto`, and the others pass it on.
- Every way into your app goes through the same number of proxies.
- `Host` stays unchanged. In nginx, add `proxy_set_header Host $host;`. `X-Forwarded-Host` and `Forwarded` aren't read.
- For WebSocket, `Upgrade` and `Connection` are forwarded. If `Host` changes, pages from your own site are rejected.
- Idle timeouts are longer than your longest silence. SoyTS never cuts a quiet response, but proxies often do.

## Reject unusual paths at the proxy

If a proxy controls access by path, make sure it rejects the following requests. On Node.js, the adapter returns 400. Bun rewrites the address before the adapter sees it, so your app gets:

| Request line | What the app sees on Bun |
| --- | --- |
| A backslash, `/a\b` | A slash, `/a/b` |
| A complete URL, `http://evil.test/admin` | `/admin`, with the host from `Host` |
| Bytes that aren't ASCII | The text as UTF-8. Invalid bytes become `U+FFFD` |
