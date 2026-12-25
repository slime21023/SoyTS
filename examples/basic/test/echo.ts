/** Sends a message to `/echo` and returns the reply. */
export function echo(url: string, message: string): Promise<unknown> {
  const ws = new WebSocket(new URL("/echo", url.replace(/^http/, "ws")));
  return new Promise((resolve, reject) => {
    ws.addEventListener("open", () => ws.send(message));
    ws.addEventListener("error", () => reject(new Error("Can't connect")));
    ws.addEventListener("message", ({ data }) => {
      ws.close();
      resolve(data);
    });
  });
}
