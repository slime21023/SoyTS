import type { AnyStep, Guard } from "../request/pipeline.ts";

interface OAuthFlow {
  scopes: Readonly<Record<string, string>>;
  refreshUrl?: string;
}

/** A way to sign in, in the format of an OpenAPI 3.1 security scheme. */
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

/** Security schemes by name. If there are several, any of them is enough. */
export type SecuritySchemes = Readonly<Record<string, SecurityScheme>>;

const described = new WeakMap<object, SecuritySchemes>();

/**
 * Describes which credentials a guard accepts, so that the OpenAPI document lists its routes as
 * needing sign-in.
 *
 * It doesn't check requests. It returns the same guard, so the audit isn't affected.
 */
export function describeSecurity<G extends Guard<never>>(guard: G, schemes: SecuritySchemes): G {
  const names = Object.keys(schemes);
  if (names.length === 0)
    throw new TypeError("describeSecurity needs at least one security scheme");
  for (const name of names) {
    if (!/^[\w.-]+$/.test(name)) {
      throw new TypeError(
        `The security scheme name "${name}" can contain only letters, digits, and . _ -`,
      );
    }
  }
  described.set(guard, schemes);
  return guard;
}

/** The schemes of each guard. A guard that appears more than once counts once. */
export function securityOf(steps: readonly AnyStep[]): SecuritySchemes[] {
  return [...new Set(steps)]
    .map((step) => described.get(step))
    .filter((schemes) => schemes !== undefined);
}
