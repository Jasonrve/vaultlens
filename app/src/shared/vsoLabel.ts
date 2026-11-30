// Parses a `vso: <url>` line from a Kubernetes auth method description.
// Shared by the server (Prometheus SD) and the client (header icon, description pills).

/**
 * Normalise a VSO metrics URL. Accepts `host:port`, `host:port/path`, or full URLs.
 * Missing scheme → http://. Missing path → /metrics. Returns undefined if not a usable URL.
 */
export function normalizeVsoUrl(raw: string): string | undefined {
  // A bare host must look like one (dot, port or path) so `vso: production` is not treated as a URL.
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw);
  if (!hasScheme && !/[.:/]/.test(raw)) return undefined;
  try {
    const url = new URL(hasScheme ? raw : `http://${raw}`);
    if (!url.hostname) return undefined;
    if (url.pathname === '/' || url.pathname === '') url.pathname = '/metrics';
    return url.toString();
  } catch {
    return undefined;
  }
}

const VSO_LINE = /^\s*vso(?:-url)?\s*[:=]\s*(\S+)[ \t]*$/i;

/** Returns the normalised VSO URL from the first matching line of a description. */
export function parseVsoUrl(description: string | undefined): string | undefined {
  for (const line of (description ?? '').split(/\r?\n/)) {
    const raw = line.match(VSO_LINE)?.[1];
    const url = raw ? normalizeVsoUrl(raw) : undefined;
    if (url) return url;
  }
  return undefined;
}
