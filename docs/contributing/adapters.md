# Write an adapter

An adapter connects an app to a platform. Everything you need is in `@soyts/core/host`, and the result has to pass all cases in `@soyts/conformance`.

## Provide run

On a platform with a long-running process, implement `createServer` and pass it to `runOn` in a `Host`, together with `env`, `onSignal`, and `exit`. `runOn` handles startup and shutdown.

The server has to do the following:

- Support the `hostname` and `logger` options.
- Keep a response open while it's idle.
- Cut the remaining connections when the `signal` passed to `stop` aborts.
- Leave the body size alone. The app enforces `maxBodyBytes`.

## Pass requests to the app

Call `serve(app, request, connection)`, not `app.fetch`. Set all three fields of `connection`, with `undefined` for what the platform can't do:

- `clientAddress`: the address of the direct connection. Don't read `X-Forwarded-For`, because `behindProxy` does that.
- `shutdown`: a signal that aborts when `stop` is called, so that event streams and WebSocket connections end at once.
- `upgrade`: only for requests with `Upgrade: websocket`. The connection implements `Transport`.

For WebSocket, accept messages of at least `maxSocketBytes`, and detect clients that have silently disappeared. If the platform stops your code after a disconnect, wait for `Receiver.finished`.

## Handle errors

- Return 400 for an invalid `Host`, and 501 for a method that `Request` doesn't support.
- Return 500 without details if the app throws. Don't log failures caused by a client that disconnected.
- If a stream fails while you send it, check `isLogged(error)` first. Log the error only if the app hasn't.

## Test it

Run the cases from `@soyts/conformance`. A runtime that can't start inside the test process, such as Workers, needs its own tests. Start it with `startWorker` from `@soyts/conformance/worker`.

The suite also sends malformed raw requests and checks what must always hold:

- No 5xx except 501 and 505
- A body is never read as another request
- `Host` never changes the path
- The server stays available

Set `FUZZ_RUNS` for more cases, and `FUZZ_SEED` to repeat a failure.
