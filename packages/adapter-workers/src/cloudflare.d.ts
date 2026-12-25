// 只宣告用到的部分。安裝 @cloudflare/workers-types 會和其他運行時的全域型別衝突。
declare module "cloudflare:workers" {
  export function waitUntil(promise: Promise<unknown>): void;
}
