/** 送一則訊息給 `/echo`，回傳收到的回覆。 */
export function echo(url: string, message: string): Promise<unknown> {
  const ws = new WebSocket(new URL("/echo", url.replace(/^http/, "ws")));
  return new Promise((resolve, reject) => {
    ws.addEventListener("open", () => ws.send(message));
    ws.addEventListener("error", () => reject(new Error("無法連線")));
    ws.addEventListener("message", ({ data }) => {
      ws.close();
      resolve(data);
    });
  });
}
