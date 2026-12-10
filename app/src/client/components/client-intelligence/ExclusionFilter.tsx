import { useEffect, useRef, useState } from 'react';
import type { ClientExclusions } from '../../../shared/clientIntelligence';
import { getClientOptions } from '../../lib/api';
import { backendLabel } from './shared';

type Group = keyof ClientExclusions;
const labels: Record<Group, string> = { clients: 'Clients', auths: 'Auths', roles: 'Roles', ips: 'IPs' };

export default function ExclusionFilter({ days, value, onApply, onClose }: {
  days: number; value: ClientExclusions; onApply: (value: ClientExclusions) => void; onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState(value);
  const [group, setGroup] = useState<Group>('clients');
  const [search, setSearch] = useState('');
  const [options, setOptions] = useState<Awaited<ReturnType<typeof getClientOptions>> | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    ref.current?.showModal();
    let live = true;
    getClientOptions(days).then((v) => { if (live) setOptions(v); })
      .catch((e: unknown) => { if (live) setError(e instanceof Error ? e.message : 'Failed to load exclusion options'); });
    return () => { live = false; };
  }, [days]);

  const choices = group === 'clients'
    ? [...new Map((options?.clients ?? []).map((c) => [c.id, { id: c.id, label: c.name, detail: c.mount }])).values()]
    : group === 'ips' ? (options?.ips ?? []).map((v) => ({ id: v, label: v, detail: undefined }))
    : (options?.[group] ?? []).map((v) => ({ id: v.id, label: group === 'auths' && v.id.startsWith('type:') ? `All ${backendLabel(v.id.slice(5))} backends` : v.name, detail: v.detail }));
  for (const id of draft[group]) if (!choices.some((c) => c.id === id)) choices.push({ id, label: id, detail: undefined });
  choices.sort((a, b) => a.label.localeCompare(b.label));
  const matching = choices.filter((c) => `${c.label} ${c.detail ?? ''}`.toLowerCase().includes(search.toLowerCase()));
  const toggle = (id: string) => {
    const items = draft[group];
    const next = { ...draft, [group]: items.includes(id) ? items.filter((v) => v !== id) : [...items, id] };
    if (next[group].length > 200 || encodeURIComponent(JSON.stringify(next)).length > 4000) {
      setError('Too many exclusions for one view. Remove some selections before adding more.');
      return;
    }
    setError('');
    setDraft(next);
  };

  return (
    <dialog ref={ref} aria-labelledby="exclusions-title" onCancel={(e) => { e.preventDefault(); onClose(); }}
      className="w-[min(34rem,95vw)] rounded-xl border border-[var(--ci-border-2)] bg-[var(--ci-panel)] p-5 text-[var(--ci-text)] shadow-2xl backdrop:bg-black/50">
      <div className="flex items-center justify-between gap-3">
        <h2 id="exclusions-title" className="text-lg font-semibold">Exclude from view</h2>
        <button type="button" className="ci-btn" aria-label="Close exclusions" onClick={onClose}>✕</button>
      </div>
      <p className="ci-muted mt-2 text-xs">Exclusions apply to the dashboard and exports. Excluded IPs remove only traffic from those IPs.</p>
      <div className="mt-4 flex flex-wrap gap-2">
        {(Object.keys(labels) as Group[]).map((g) => <button key={g} type="button" className="ci-btn" aria-pressed={group === g}
          onClick={() => { setGroup(g); setSearch(''); }}>{labels[g]} ({draft[g].length})</button>)}
      </div>
      <input className="ci-input mt-3 w-full" type="search" value={search} onChange={(e) => setSearch(e.target.value)} aria-label={`Search ${labels[group]}`} placeholder={`Search ${labels[group].toLowerCase()}`} />
      {error && <p role="alert" className="mt-2 text-xs text-red-700">{error}</p>}
      <div className="mt-2 max-h-64 overflow-y-auto" aria-label={`${labels[group]} options`}>
        {!options && !error ? <p className="ci-muted p-2 text-xs">Loading options…</p> : matching.length === 0 ? <p className="ci-muted p-2 text-xs">No matching options.</p> : matching.map((c) => (
          <label key={c.id} className="flex items-center gap-2 rounded p-2 text-sm hover:bg-[var(--ci-hover)]">
            <input type="checkbox" checked={draft[group].includes(c.id)} onChange={() => toggle(c.id)} />
            <span className="min-w-0 break-all">{c.label}{c.detail && <span className="ci-muted ml-2 text-xs">{c.detail}</span>}</span>
          </label>
        ))}
      </div>
      <div className="mt-4 flex justify-between gap-2">
        <button type="button" className="ci-btn" onClick={() => { setDraft({ clients: [], auths: [], roles: [], ips: [] }); setError(''); }}>Clear exclusions</button>
        <div className="flex gap-2"><button type="button" className="ci-btn" onClick={onClose}>Cancel</button><button type="button" className="ci-btn ci-btn-primary" disabled={!options} onClick={() => onApply(draft)}>Apply</button></div>
      </div>
    </dialog>
  );
}
