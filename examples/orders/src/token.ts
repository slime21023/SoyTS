// Signed tokens for the demo. In production, use an established authentication solution.
const encoder = new TextEncoder();

export async function hashPassword(password: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(password));
  return toHex(digest);
}

export interface Tokens {
  issue(userId: string): Promise<string>;
  /** Returns undefined if the signature is wrong or the token has expired. */
  verify(token: string): Promise<string | undefined>;
}

export async function createTokens(secret: string, lifetimeMs = 3_600_000): Promise<Tokens> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
  return {
    async issue(userId) {
      const payload = `${userId}.${Date.now() + lifetimeMs}`;
      return `${payload}.${toHex(await crypto.subtle.sign("HMAC", key, encoder.encode(payload)))}`;
    },
    async verify(token) {
      const [userId, expires, signature, ...rest] = token.split(".");
      if (!userId || !expires || !signature || rest.length > 0) return undefined;
      if (!/^([0-9a-f]{2})+$/.test(signature)) return undefined;
      const bytes = Uint8Array.from(signature.match(/../g) as string[], (h) => parseInt(h, 16));
      const data = encoder.encode(`${userId}.${expires}`);
      if (!(await crypto.subtle.verify("HMAC", key, bytes, data))) return undefined;
      return Number(expires) > Date.now() ? userId : undefined;
    },
  };
}

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, "0")).join("");
}
