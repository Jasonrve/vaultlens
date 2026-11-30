import { useState, useEffect, useCallback } from 'react';
import * as api from '../lib/api';
import SuggestionsCombobox from '../components/common/SuggestionsCombobox';
import ConfirmDialog from '../components/common/ConfirmDialog';

const AUDIT_FIELDS: { id: string; label: string }[] = [
  { id: 'accessor', label: 'Accessor' },
  { id: 'display_name', label: 'Display Name' },
  { id: 'entity_id', label: 'Entity ID' },
  { id: 'user', label: 'User' },
];

type FormState = {
  name: string;
  secretPath: string;
  endpoint: string;
  matchFields: string[];
  matchValues: Record<string, string>;
};

type FormErrors = {
  name?: string;
  secretPath?: string;
  endpoint?: string;
};

function validateForm(form: FormState): FormErrors {
  const errors: FormErrors = {};

  if (!form.name.trim()) {
    errors.name = 'Name is required';
  }

  if (!form.secretPath.trim()) {
    errors.secretPath = 'Secret path pattern is required';
  } else if (form.secretPath.includes('..')) {
    errors.secretPath = 'Path pattern must not contain ".."';
  } else if (!/^[a-zA-Z0-9\-_.*+/%]+$/.test(form.secretPath.trim())) {
    // Same language as the old nested pattern (both classes include "/"), without the backtracking.
    errors.secretPath =
      'Invalid path pattern. Use alphanumeric characters, hyphens, underscores, slashes, and * / + wildcards only.';
  }

  if (!form.endpoint.trim()) {
    errors.endpoint = 'Endpoint URL is required';
  } else {
    try {
      const url = new URL(form.endpoint.trim());
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        errors.endpoint = 'Endpoint must use http:// or https:// protocol';
      } else {
        const hostname = url.hostname;
        const ssrfPatterns = [
          /^localhost$/i,
          /^127\./,
          /^10\./,
          /^192\.168\./,
          /^172\.(1[6-9]|2\d|3[01])\./,
          /^169\.254\./,
          /^\[?::1\]?$/,
          /^\[?fc[0-9a-f][0-9a-f]:/i,
        ];
        if (ssrfPatterns.some((p) => p.test(hostname))) {
          errors.endpoint = 'Endpoint must not target localhost or private network addresses';
        }
      }
    } catch {
      errors.endpoint = 'Invalid URL format — must be a full URL (e.g. https://hooks.example.com/...)';
    }
  }

  return errors;
}

const EMPTY_FORM: FormState = {
  name: '',
  secretPath: '',
  endpoint: '',
  matchFields: [],
  matchValues: {},
};

export default function HooksPage() {
  const [hooks, setHooks] = useState<api.WebhookConfig[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [testing, setTesting] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [formErrors, setFormErrors] = useState<FormErrors>({});
  const [auditFieldSuggestions, setAuditFieldSuggestions] = useState<Record<string, string[]>>({});
  const [confirmTarget, setConfirmTarget] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const hookList = await api.getHooks();
      setHooks(hookList);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load webhooks');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadData(); }, [loadData]);

  // When the form opens, fetch recent audit log entries and extract unique
  // field values to populate the filter value datalists.
  useEffect(() => {
    if (!showForm) return;
    api.getAuditLogs({ limit: 200 }).then((result) => {
      const acc: Record<string, Set<string>> = {
        accessor: new Set(),
        display_name: new Set(),
        entity_id: new Set(),
        user: new Set(),
      };
      for (const entry of result.entries) {
        const isHmac = (v: string) => !v || v.startsWith('hmac-sha256:');
        if (!isHmac(entry.clientTokenAccessor)) acc.accessor.add(entry.clientTokenAccessor);
        if (!isHmac(entry.displayName)) {
          acc.display_name.add(entry.displayName);
          acc.user.add(entry.displayName);
        }
        if (!isHmac(entry.entityId)) acc.entity_id.add(entry.entityId);
      }
      setAuditFieldSuggestions({
        accessor: [...acc.accessor],
        display_name: [...acc.display_name],
        entity_id: [...acc.entity_id],
        user: [...acc.user],
      });
    }).catch(() => { /* suggestions are optional */ });
  }, [showForm]);

  const handleSave = async () => {
    setError(null);
    setSuccessMsg(null);
    const errors = validateForm(form);
    if (Object.keys(errors).length > 0) {
      setFormErrors(errors);
      return;
    }
    setFormErrors({});
    try {
      if (editingId) {
        await api.updateHook(editingId, {
          name: form.name,
          secretPath: form.secretPath,
          endpoint: form.endpoint,
          matchFields: form.matchFields,
          matchValues: form.matchValues,
        });
        setSuccessMsg('Webhook updated');
      } else {
        await api.createHook(form.name, form.secretPath, form.endpoint, form.matchFields, form.matchValues);
        setSuccessMsg('Webhook created');
      }
      setShowForm(false);
      setEditingId(null);
      setForm(EMPTY_FORM);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save webhook');
    }
  };

  const handleEdit = (hook: api.WebhookConfig) => {
    setForm({
      name: hook.name,
      secretPath: hook.secretPath,
      endpoint: hook.endpoint,
      matchFields: hook.matchFields ?? [],
      matchValues: hook.matchValues ?? {},
    });
    setEditingId(hook.id);
    setShowForm(true);
    setFormErrors({});
  };

  const handleDelete = async (id: string) => {
    setDeleting(id);
    setError(null);
    try {
      await api.deleteHook(id);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete webhook');
    } finally {
      setDeleting(null);
    }
  };

  const handleToggle = async (hook: api.WebhookConfig) => {
    try {
      await api.updateHook(hook.id, { enabled: !hook.enabled });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to toggle webhook');
    }
  };

  const handleTest = async (id: string) => {
    setTesting(id);
    setError(null);
    setSuccessMsg(null);
    try {
      const result = await api.testHook(id);
      if (result.success) {
        setSuccessMsg(`Test webhook delivered successfully (HTTP ${result.statusCode})`);
      } else {
        setError(result.error ?? `Webhook endpoint returned HTTP ${result.statusCode}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Webhook test failed');
    } finally {
      setTesting(null);
    }
  };

  const toggleMatchField = (fieldId: string) => {
    setForm((prev) => {
      const active = prev.matchFields.includes(fieldId);
      const next = active
        ? prev.matchFields.filter((f) => f !== fieldId)
        : [...prev.matchFields, fieldId];
      const nextValues = { ...prev.matchValues };
      if (active) delete nextValues[fieldId];
      return { ...prev, matchFields: next, matchValues: nextValues };
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-gray-900">Webhooks</h1>
          <p className="mt-1 text-sm text-gray-500">
            Configure webhooks to be notified when secrets at specific paths are modified.
          </p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={loadData}
            className="rounded-md border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50"
          >
            Refresh
          </button>
          <button
            onClick={() => { setShowForm(true); setEditingId(null); setForm(EMPTY_FORM); setFormErrors({}); }}
            className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700"
          >
            Add Webhook
          </button>
        </div>
      </div>

      {/* Info */}
      <div className="rounded-lg border border-blue-200 bg-blue-50 p-4">
        <h3 className="text-sm font-semibold text-blue-800 mb-1">How Webhooks Work</h3>
        <p className="text-xs text-blue-700">
          VaultLens monitors the Vault audit log for write operations (create, update, delete) on secret paths.
          When a change is detected that matches a webhook&apos;s path pattern, a POST request is sent to the endpoint.
          Use <code className="bg-blue-100 px-1 rounded">*</code> as a wildcard in the path (e.g.{' '}
          <code className="bg-blue-100 px-1 rounded">kv/*/prod/*</code>). Optional audit field filters
          narrow delivery to specific users or entities — these require the Vault audit device to have{' '}
          <code className="bg-blue-100 px-1 rounded">hmac_accessor=false</code>.
        </p>
      </div>

      {successMsg && (
        <div className="rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-700">
          {successMsg}
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          {error}
        </div>
      )}

      {/* Create/Edit Form */}
      {showForm && (
        <div className="rounded-lg border border-gray-200 bg-white p-4">
          <h2 className="text-sm font-semibold text-gray-700 mb-3">
            {editingId ? 'Edit Webhook' : 'New Webhook'}
          </h2>
          <div className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">Name</label>
              <input
                type="text"
                value={form.name}
                onChange={e => { setForm(prev => ({ ...prev, name: e.target.value })); setFormErrors(prev => ({ ...prev, name: undefined })); }}
                placeholder="e.g. Notify DevOps"
                className={`w-full rounded border px-3 py-1.5 text-sm ${formErrors.name ? 'border-red-400 focus:ring-red-400' : 'border-gray-300'}`}
              />
              {formErrors.name && <p className="mt-0.5 text-[11px] text-red-600">{formErrors.name}</p>}
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">
                Secret Path Pattern
              </label>
              <input
                type="text"
                value={form.secretPath}
                onChange={e => { setForm(prev => ({ ...prev, secretPath: e.target.value })); setFormErrors(prev => ({ ...prev, secretPath: undefined })); }}
                placeholder="e.g. kv/production/ or kv/*/prod/*"
                className={`w-full rounded border px-3 py-1.5 text-sm ${formErrors.secretPath ? 'border-red-400 focus:ring-red-400' : 'border-gray-300'}`}
              />
              {formErrors.secretPath ? (
                <p className="mt-0.5 text-[11px] text-red-600">{formErrors.secretPath}</p>
              ) : (
                <p className="text-[11px] text-gray-400 mt-0.5">
                  Use <code className="bg-gray-100 px-0.5 rounded">*</code> as a wildcard to match any path segment.
                  Without wildcards, all sub-paths are matched as a prefix.
                </p>
              )}
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">Endpoint URL</label>
              <input
                type="url"
                value={form.endpoint}
                onChange={e => { setForm(prev => ({ ...prev, endpoint: e.target.value })); setFormErrors(prev => ({ ...prev, endpoint: undefined })); }}
                placeholder="https://hooks.example.com/webhook"
                className={`w-full rounded border px-3 py-1.5 text-sm ${formErrors.endpoint ? 'border-red-400 focus:ring-red-400' : 'border-gray-300'}`}
              />
              {formErrors.endpoint && <p className="mt-0.5 text-[11px] text-red-600">{formErrors.endpoint}</p>}
            </div>

            {/* Audit field matching */}
            <div className="rounded border border-gray-200 p-3">
              <p className="text-xs font-medium text-gray-700 mb-1">
                Audit Field Filters{' '}
                <span className="font-normal text-gray-400">(optional — requires hmac_accessor=false)</span>
              </p>
              <p className="text-[11px] text-gray-400 mb-2">
                Only fire the webhook when the audit event contains these values (case-insensitive substring match).
              </p>
              <div className="space-y-2">
                {AUDIT_FIELDS.map(f => (
                  <div key={f.id} className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      id={`mf-${f.id}`}
                      checked={form.matchFields.includes(f.id)}
                      onChange={() => toggleMatchField(f.id)}
                      className="h-3.5 w-3.5 rounded border-gray-300 text-blue-600"
                    />
                    <label htmlFor={`mf-${f.id}`} className="text-xs text-gray-700 w-28 shrink-0">
                      {f.label}
                    </label>
                    {form.matchFields.includes(f.id) && (
                      <>
                        <SuggestionsCombobox
                          value={form.matchValues[f.id] ?? ''}
                          onChange={(v) =>
                            setForm(prev => ({
                              ...prev,
                              matchValues: { ...prev.matchValues, [f.id]: v },
                            }))
                          }
                          suggestions={auditFieldSuggestions[f.id] ?? []}
                          placeholder={`Filter by ${f.label.toLowerCase()}…`}
                          className="flex-1"
                          inputClassName="w-full rounded border border-gray-300 px-2 py-1 text-xs focus:border-blue-400 focus:outline-none"
                        />
                      </>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div className="flex gap-2">
              <button
                onClick={handleSave}
                disabled={!form.name || !form.secretPath || !form.endpoint}
                className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {editingId ? 'Update' : 'Create'}
              </button>
              <button
                onClick={() => { setShowForm(false); setEditingId(null); setFormErrors({}); }}
                className="rounded-md border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Hooks List */}
      {loading ? (
        <div className="flex justify-center py-12">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-gray-300 border-t-blue-600" />
        </div>
      ) : hooks.length === 0 ? (
        <div className="rounded-lg border border-gray-200 bg-white p-8 text-center text-gray-500">
          <p className="text-sm">No webhooks configured.</p>
          <p className="text-xs mt-1">Click &quot;Add Webhook&quot; to create your first webhook.</p>
        </div>
      ) : (
        <div className="rounded-lg border border-gray-200 bg-white overflow-hidden">
          <div className="divide-y divide-gray-100">
            {hooks.map(hook => (
              <div key={hook.id} className="px-4 py-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <button
                      onClick={() => handleToggle(hook)}
                      className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${hook.enabled ? 'bg-green-500' : 'bg-gray-300'}`}
                    >
                      <span className={`inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform ${hook.enabled ? 'translate-x-4' : 'translate-x-0.5'}`} />
                    </button>
                    <div>
                      <span className="text-sm font-medium text-gray-900">{hook.name}</span>
                      <span className={`ml-2 text-xs ${hook.enabled ? 'text-green-600' : 'text-gray-400'}`}>
                        {hook.enabled ? 'Active' : 'Disabled'}
                      </span>
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <button
                      onClick={() => handleTest(hook.id)}
                      disabled={testing === hook.id}
                      className="rounded border border-gray-300 px-2 py-1 text-xs text-gray-600 hover:bg-gray-50 disabled:opacity-50"
                    >
                      {testing === hook.id ? 'Testing...' : 'Test'}
                    </button>
                    <button
                      onClick={() => handleEdit(hook)}
                      className="rounded border border-gray-300 px-2 py-1 text-xs text-gray-600 hover:bg-gray-50"
                    >
                      Edit
                    </button>
                    <button
                      onClick={() => setConfirmTarget(hook.id)}
                      disabled={deleting === hook.id}
                      className="rounded border border-red-300 px-2 py-1 text-xs text-red-600 hover:bg-red-50 disabled:opacity-50"
                    >
                      {deleting === hook.id ? '...' : 'Delete'}
                    </button>
                  </div>
                </div>
                <div className="mt-2 flex flex-wrap gap-x-4 text-xs text-gray-500">
                  <span>Path: <code className="bg-gray-100 px-1 rounded">{hook.secretPath}</code></span>
                  <span>Endpoint: <code className="bg-gray-100 px-1 rounded">{hook.endpoint}</code></span>
                  <span>Triggered: {hook.triggerCount} time{hook.triggerCount !== 1 ? 's' : ''}</span>
                  {hook.lastTriggered && <span>Last: {new Date(hook.lastTriggered).toLocaleString()}</span>}
                  {(hook.matchFields?.length ?? 0) > 0 && (
                    <span>
                      Filters:{' '}
                      {hook.matchFields.map(f => {
                        const label = AUDIT_FIELDS.find(af => af.id === f)?.label ?? f;
                        const val = hook.matchValues?.[f];
                        return (
                          <code key={f} className="bg-gray-100 px-1 rounded mr-1">
                            {label}{val ? `="${val}"` : ''}
                          </code>
                        );
                      })}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
      <ConfirmDialog
        open={confirmTarget !== null}
        title="Delete webhook"
        message="Delete this webhook? This cannot be undone."
        onCancel={() => setConfirmTarget(null)}
        onConfirm={() => {
          const id = confirmTarget;
          setConfirmTarget(null);
          if (id) void handleDelete(id);
        }}
      />
    </div>
  );
}
