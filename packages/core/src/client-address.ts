const addresses = new WeakMap<Request, string>();

/**
 * 用戶端的位址，adapter 沒有提供時是 undefined。
 * 預設是直接連線的位址，放在代理後面時就是代理的位址。要還原用戶端的位址，用 behindProxy。
 */
export function getClientAddress(request: Request): string | undefined {
  return addresses.get(request);
}

/** 給 adapter 和 behindProxy 使用。 */
export function setClientAddress(request: Request, address: string): void {
  // 雙協定監聽時，IPv4 會寫成 ::ffff:127.0.0.1。
  addresses.set(request, address.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, ""));
}
