import { AsyncLocalStorage } from 'async_hooks';

// Holds the end-user's client IP for the lifetime of one HTTP request, so outbound
// Vault calls can forward it in X-Forwarded-For. Vault records that address in the
// audit log (remote_address) instead of the vaultlens pod IP.
const clientIpStorage = new AsyncLocalStorage<string>();

export function runWithClientIp<T>(ip: string, fn: () => T): T {
  return clientIpStorage.run(ip, fn);
}

export function currentClientIp(): string | undefined {
  return clientIpStorage.getStore() || undefined;
}
