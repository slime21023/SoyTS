// 只宣告用到的部分。安裝 @cloudflare/workers-types 會和其他運行時的全域型別衝突。
declare module "cloudflare:workers" {
  /** 設定、secret 與 binding。這個範例只有字串。 */
  export const env: Readonly<Record<string, string | undefined>>;
}
