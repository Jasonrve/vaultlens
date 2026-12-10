import type { ActivityResponse, BackendsResponse, ClientQuery, CoverageInfo, TopResponse, VaultClientIdentity } from '../../shared/clientIntelligence.js';

/** Escapes a CSV cell and neutralises spreadsheet formula injection (=, +, -, @, tab, CR). */
export function csvCell(v: unknown): string {
  let s = v === undefined || v === null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const CSV_HEADER = [
  'client_id', 'display_name', 'client_type', 'category', 'auth_backend', 'auth_mount', 'mount_accessor', 'auth_role',
  'vault_namespace', 'primary_identifier', 'backend_fields', 'source_ips', 'requests_window', 'requests_24h', 'requests_7d',
  'requests_30d', 'observed_errors', 'first_observed', 'last_observed', 'confidence', 'in_vault_activity', 'data_sources',
];

export function csvRow(c: VaultClientIdentity): string {
  return [
    c.id, c.displayName, c.clientType, c.category, c.auth.type, c.auth.mountPath, c.auth.mountAccessor, c.auth.role,
    c.vaultNamespace, c.source.primaryIdentifier.replace(/\n/g, ' '),
    c.source.fields.map((f) => `${f.label}=${f.value} [${f.source}]`).join('; '),
    c.network.observedIps.join(' '), c.activity.requests, c.activity.requests24h, c.activity.requests7d, c.activity.requests30d,
    c.activity.observedErrors, c.activity.firstObservedAt, c.activity.lastObservedAt, c.source.confidence,
    c.activity.inVaultActivity, c.origins.join(' '),
  ].map(csvCell).join(',');
}

/** Yields CSV in chunks so large inventories never need one big string. */
export function* csvChunks(clients: Iterable<VaultClientIdentity>): Generator<string> {
  yield CSV_HEADER.join(',') + '\n';
  for (const c of clients) yield csvRow(c) + '\n';
}

/** Yields a JSON document {meta, clients:[...]} in chunks. */
export function* jsonChunks(clients: Iterable<VaultClientIdentity>, meta: { days: number; coverage: CoverageInfo; exportedAt: string }): Generator<string> {
  yield `{"meta":${JSON.stringify({ ...meta, note: 'Request counts are audit-observed within coverage; Vault activity is deduplicated client usage, not request volume.' })},"clients":[`;
  let first = true;
  for (const c of clients) {
    yield (first ? '' : ',') + JSON.stringify(c);
    first = false;
  }
  yield ']}';
}

/** Top callers followed by per-auth-method totals, as two CSV sections. */
export function topCsv(t: TopResponse): string {
  const row = (cells: unknown[]) => cells.map(csvCell).join(',') + '\n';
  const pct = (n: number) => Math.round(n * 1000) / 10;
  return row(['rank', 'client_id', 'display_name', 'auth_backend', 'auth_role', 'requests', 'share_pct', 'errors', 'last_seen'])
    + t.clients.map((c, k) => row([k + 1, c.id, c.displayName, c.backend, c.role, c.requests, pct(c.share), c.errors, c.lastSeen])).join('')
    + '\n' + row(['auth_backend', 'clients', 'requests', 'share_pct'])
    + t.backends.map((b) => row([b.type, b.clients, b.requests, pct(b.share)])).join('');
}

const html = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Standalone report: charts summarize the dashboard; the table uses inventory filters. */
export function* htmlChunks(clients: Iterable<VaultClientIdentity>, activity: ActivityResponse, backends: BackendsResponse, query: ClientQuery, partial: boolean): Generator<string> {
  const points = activity.points;
  const days = query.days;
  const max = Math.max(1, ...points.map((p) => p.total));
  const width = Math.max(600, points.length * 22);
  const col = width / Math.max(points.length, 1);
  yield `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Vault Client Intelligence</title><style>
body{font:14px system-ui,sans-serif;color:#172033;margin:2em}table{border-collapse:collapse;width:100%}th,td{border:1px solid #ddd;padding:.4em;text-align:left}th{background:#f2f4f8}svg{max-width:100%;height:auto}.chart{overflow-x:auto}.bar{fill:#4f46e5}small{color:#555}</style></head><body>
<h1>Client Intelligence</h1><p>Exported ${html(new Date().toISOString())}; last ${days} days. Charts reflect dashboard exclusions; the table also reflects inventory filters.</p>
<p>Inventory filters: ${html([query.search && `search: ${query.search}`, query.backend && `backend: ${query.backend}`, query.mount && `mount: ${query.mount}`, query.ip && `IP: ${query.ip}`, query.unidentified && 'unidentified only'].filter(Boolean).join('; ') || 'none')}.
Exclusions: ${html(query.exclusions ? Object.entries(query.exclusions).map(([k, v]) => `${k}: ${v.length}`).join(', ') : 'none')}.</p>
<p>${partial ? 'Vault client activity is unavailable or incomplete. ' : ''}${activity.coverage.auditAvailable ? `Audit coverage: ${html(activity.coverage.coveredDays)} of ${days} days${activity.coverage.dataGapAt ? '; a collection gap was detected' : ''}.` : 'Audit request data is unavailable.'}</p>
<h2>Audit requests over time</h2><div class="chart"><svg viewBox="0 0 ${width} 160" role="img" aria-label="Audit requests over time">`;
  for (const [i, p] of points.entries()) {
    const height = p.total / max * 125;
    yield `<rect class="bar" x="${i * col + 1}" y="${135 - height}" width="${Math.max(1, col - 2)}" height="${height}"><title>${html(p.day)}: ${p.total} requests</title></rect>`;
  }
  for (const [i, p] of points.entries()) if (i % Math.max(1, Math.ceil(points.length / 6)) === 0) {
    yield `<text x="${i * col}" y="154" font-size="9">${html(p.day)}</text>`;
  }
  yield `</svg></div><small>${points.length ? `${html(points[0]!.day)} to ${html(points[points.length - 1]!.day)}; largest bucket: ${max} requests` : 'No observed requests.'}</small><h2>Clients by auth backend</h2>`;
  const total = backends.backends.reduce((sum, b) => sum + b.count, 0);
  if (!total) yield '<p>No clients to group.</p>';
  for (const b of backends.backends) {
    yield `<div>${html(b.type)}: ${b.count} <svg viewBox="0 0 300 12" width="300" height="12" role="img" aria-label="${html(b.type)}: ${b.count} clients"><rect class="bar" width="${(b.count / total) * 300}" height="12"/></svg></div>`;
  }
  yield '<h2>Observed clients</h2><table><thead><tr><th>Client</th><th>Auth backend</th><th>Role</th><th>Source IPs</th><th>Requests</th><th>Errors</th><th>Last seen</th></tr></thead><tbody>';
  for (const c of clients) {
    yield `<tr><td>${html(c.displayName)}</td><td>${html(c.auth.type)}</td><td>${html(c.auth.role)}</td><td>${html(c.network.observedIps.join(', '))}</td><td>${html(c.activity.requests ?? '—')}</td><td>${html(c.activity.observedErrors ?? '—')}</td><td>${html(c.activity.lastObservedAt)}</td></tr>`;
  }
  yield '</tbody></table></body></html>';
}
