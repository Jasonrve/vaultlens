import { config } from '../config/index.js';
import { parseVsoUrl } from '../../shared/vsoLabel.js';

export { parseVsoUrl };

// shortcut: in-memory cache filled from user requests, empty after restart until someone lists auth methods.
const targets = new Map<string, string>();

export function updateVsoTargets(
  methods: Array<{ path: string; type: string; description?: string }>,
): void {
  targets.clear();
  for (const m of methods) {
    const url = m.type === 'kubernetes' ? parseVsoUrl(m.description) : undefined;
    if (url) targets.set(m.path.replace(/\/$/, ''), url);
  }
}

export function getVsoUrl(mount: string): string | undefined {
  return targets.get(mount);
}

/** Prometheus http_sd_configs payload. */
export function getHttpSd(): Array<{ targets: string[]; labels: Record<string, string> }> {
  const out = [];
  for (const [mount, raw] of targets) {
    try {
      const u = new URL(raw);
      out.push({
        targets: [u.host],
        labels: {
          job: 'vso',
          auth_method: mount,
          __scheme__: u.protocol.replace(':', ''),
          __metrics_path__: u.pathname === '/' ? '/metrics' : u.pathname,
        },
      });
    } catch { /* skip malformed URL */ }
  }
  return out;
}

export interface VsoStatus {
  configured: boolean;
  hasLabel: boolean;
  up: boolean | null;
}

export async function getVsoStatus(
  mount: string,
  fetchFn: typeof fetch = fetch,
  prometheusUrl: string = config.prometheusUrl,
): Promise<VsoStatus> {
  const hasLabel = targets.has(mount);
  if (!prometheusUrl || !hasLabel) return { configured: !!prometheusUrl, hasLabel, up: null };
  const escaped = mount.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const query = `up{job="vso",auth_method="${escaped}"}`;
  try {
    const resp = await fetchFn(
      `${prometheusUrl.replace(/\/$/, '')}/api/v1/query?query=${encodeURIComponent(query)}`,
      { signal: AbortSignal.timeout(5000) },
    );
    const body = (await resp.json()) as { data?: { result?: Array<{ value: [number, string] }> } };
    const result = body.data?.result ?? [];
    return { configured: true, hasLabel, up: result.length ? result.every((r) => r.value[1] === '1') : null };
  } catch {
    return { configured: true, hasLabel, up: null };
  }
}
