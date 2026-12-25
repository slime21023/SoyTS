import type { AnyStep, Guard } from "../request/pipeline.ts";

interface OAuthFlow {
  scopes: Readonly<Record<string, string>>;
  refreshUrl?: string;
}

/** 一種登入方式，格式是 OpenAPI 3.1 的 Security Scheme。 */
export type SecurityScheme = { description?: string } & (
  | { type: "http"; scheme: string; bearerFormat?: string }
  | { type: "apiKey"; in: "header" | "cookie" | "query"; name: string }
  | { type: "openIdConnect"; openIdConnectUrl: string }
  | { type: "mutualTLS" }
  | {
      type: "oauth2";
      flows: {
        authorizationCode?: OAuthFlow & { authorizationUrl: string; tokenUrl: string };
        clientCredentials?: OAuthFlow & { tokenUrl: string };
        password?: OAuthFlow & { tokenUrl: string };
        implicit?: OAuthFlow & { authorizationUrl: string };
      };
    }
);

/** 名稱對應登入方式。有多個時，符合其中一種即可。 */
export type SecuritySchemes = Readonly<Record<string, SecurityScheme>>;

const described = new WeakMap<object, SecuritySchemes>();

/**
 * 標明 guard 接受哪些登入方式，經過它的路由在 OpenAPI 文件裡就會列為需要登入。
 * 只用來產生文件，不會檢查請求。回傳原本的 guard，不影響稽核。
 */
export function describeSecurity<G extends Guard<never>>(guard: G, schemes: SecuritySchemes): G {
  const names = Object.keys(schemes);
  if (names.length === 0) throw new TypeError("describeSecurity 至少要有一種登入方式");
  for (const name of names) {
    if (!/^[\w.-]+$/.test(name)) {
      throw new TypeError(`登入方式的名稱 "${name}" 只能用英文、數字和 . _ -`);
    }
  }
  described.set(guard, schemes);
  return guard;
}

/** 各個 guard 接受的登入方式。同一個 guard 出現多次只算一次。 */
export function securityOf(steps: readonly AnyStep[]): SecuritySchemes[] {
  return [...new Set(steps)]
    .map((step) => described.get(step))
    .filter((schemes) => schemes !== undefined);
}
