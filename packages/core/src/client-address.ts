const addresses = new WeakMap<Request, string>();

/**
 * 直接連線到伺服器的位址，adapter 沒有提供時是 undefined。
 * 放在代理後面時拿到的是代理的位址。框架不讀 X-Forwarded-For，因為用戶端可以偽造。
 */
export function getClientAddress(request: Request): string | undefined {
  return addresses.get(request);
}

/** 給 adapter 使用。 */
export function setClientAddress(request: Request, address: string): void {
  // 雙協定監聽時，IPv4 會寫成 ::ffff:127.0.0.1。
  addresses.set(request, address.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, ""));
}
