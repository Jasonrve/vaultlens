import { useState, useEffect } from 'react';
import { useParams, Link } from 'react-router-dom';
import * as api from '../../lib/api';
import type { AuthMethod } from '../../types';
import LoadingSpinner from '../common/LoadingSpinner';
import AuthMethodConfig from './AuthMethodConfig';
import AuthMethodTune from './AuthMethodTune';
import RoleList from './RoleList';
import { AuthMethodMeta } from './AuthMethodMeta';
import RelationshipGraphModal from '../common/RelationshipGraphModal';
import AuditErrorBadge from '../common/AuditErrorBadge';
import AuthActionBar from './AuthActionBar';
import VsoResourcesTab from './VsoResourcesTab';
import VsoLogsTab from './VsoLogsTab';
import { SiKubernetes } from 'react-icons/si';
import { parseVsoUrl } from '../../../shared/vsoLabel';

type Tab = 'Configuration' | 'Method Options' | 'Roles' | 'VSO Resources' | 'VSO Logs';
const ALL_TABS: Tab[] = ['Roles', 'Configuration', 'Method Options', 'VSO Resources', 'VSO Logs'];

function tabLabel(tab: Tab) {
  if (tab === 'VSO Resources') {
    return <span className="inline-flex items-center gap-1.5"><SiKubernetes className="h-3.5 w-3.5" /> Resources</span>;
  }
  return tab;
}

export default function AuthMethodDetail() {
  const { method = '' } = useParams<{ method: string }>();
  const [activeTab, setActiveTab] = useState<Tab>('Roles');
  const [methodInfo, setMethodInfo] = useState<AuthMethod | null>(null);
  const [loading, setLoading] = useState(true);
  const [showGraph, setShowGraph] = useState(false);
  const [tuneAccessible, setTuneAccessible] = useState(true);
  const [errorCounts, setErrorCounts] = useState<api.AuditErrorCounts | null>(null);
  const [vsoResourcesEnabled, setVsoResourcesEnabled] = useState(false);
  const [vsoLogsEnabled, setVsoLogsEnabled] = useState(false);

  // Resolve the method type from the auth methods list
  useEffect(() => {
    api.getAuthMethodsConfig()
      .then((cfg) => {
        setVsoResourcesEnabled(cfg.enableVsoResources);
        setVsoLogsEnabled(cfg.enableVsoLogs);
      })
      .catch(() => {
        setVsoResourcesEnabled(false);
        setVsoLogsEnabled(false);
      });
  }, []);

  useEffect(() => {
    api.getAuthMethods()
      .then((methods) => {
        const key = `${method}/`;
        const found = methods.find((m) => m.path === key || m.path === method);
        setMethodInfo(found ?? null);
      })
      .catch(() => setMethodInfo(null))
      .finally(() => setLoading(false));
  }, [method]);

  // Probe tune access — hide Method Options tab if user lacks sudo permission
  useEffect(() => {
    api.getAuthMethodTune(method)
      .then(() => setTuneAccessible(true))
      .catch((err: unknown) => {
        const status = (err as { response?: { status?: number } })?.response?.status;
        if (status === 403) setTuneAccessible(false);
      });
  }, [method]);

  // Audit error counts — single call covers both the mount total (shown here)
  // and the per-role breakdown (shown in RoleList), so navigating between the
  // header and the Roles tab doesn't trigger duplicate audit scans.
  useEffect(() => {
    api.getAuditErrorCounts(method)
      .then(setErrorCounts)
      .catch(() => setErrorCounts(null));
  }, [method]);

  // Live updates — the server debounces these, so a burst of new audit errors
  // still only triggers one graceful refetch instead of spamming the UI.
  useEffect(() => {
    const unsubscribe = api.subscribeToAuditUpdates(() => {
      api.getAuditErrorCounts(method)
        .then(setErrorCounts)
        .catch(() => {});
    });
    return unsubscribe;
  }, [method]);

  const authType = methodInfo?.type ?? method;

  // VSO health from Prometheus; null = hidden (no label, Prometheus not configured, or error)
  const [vsoStatus, setVsoStatus] = useState<{ up: boolean | null } | null>(null);
  useEffect(() => {
    const hasVsoLabel = parseVsoUrl(methodInfo?.description) !== undefined;
    if (authType !== 'kubernetes' || !hasVsoLabel) { setVsoStatus(null); return; }
    let cancelled = false;
    const poll = () => api.getVsoStatus(method)
      .then((s) => { if (!cancelled) setVsoStatus(s.configured && s.hasLabel ? s : null); })
      .catch(() => { if (!cancelled) setVsoStatus(null); });
    poll();
    const id = setInterval(poll, 30000);
    return () => { cancelled = true; clearInterval(id); };
  }, [method, authType, methodInfo?.description]);

  const tabs: Tab[] = ALL_TABS.filter((t) => {
    if (t === 'Method Options') return tuneAccessible;
    if (t === 'VSO Resources') return vsoResourcesEnabled && authType === 'kubernetes';
    if (t === 'VSO Logs') return vsoLogsEnabled && authType === 'kubernetes';
    return true;
  });

  return (
    <div>
      {showGraph && (
        <RelationshipGraphModal
          entityType="authMethod"
          entityId={method}
          entityLabel={method}
          onClose={() => setShowGraph(false)}
        />
      )}
      {/* Breadcrumb + header */}
      <div className="mb-1 flex items-center gap-1.5 text-sm text-gray-500">
        <Link to="/access/auth-methods" className="hover:text-[#1563ff]">Auth Methods</Link>
        <span>/</span>
        <span className="text-gray-700 font-medium">{method}</span>
      </div>

      <div className="mb-5 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <h1 className="text-xl font-semibold text-gray-900">{method}</h1>
          {loading
            ? <LoadingSpinner className="h-4 w-4" />
            : methodInfo && (
              <span className="rounded bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-600">
                {authType}
              </span>
            )
          }
        </div>
        <div className="flex items-center gap-2">
          {vsoStatus && (
            <span
              data-testid="vso-status"
              data-status={vsoStatus.up === null ? 'unknown' : vsoStatus.up ? 'up' : 'down'}
              title={vsoStatus.up === null ? 'Vault Secrets Operator: status unknown' : vsoStatus.up ? 'Vault Secrets Operator: up' : 'Vault Secrets Operator: down'}
              className={`flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-medium ${
                vsoStatus.up === null ? 'border-gray-200 bg-gray-50 text-gray-500'
                  : vsoStatus.up ? 'border-green-200 bg-green-50 text-green-700'
                  : 'border-red-200 bg-red-50 text-red-700'
              }`}
            >
              <SiKubernetes className="h-3.5 w-3.5" />
              VSO {vsoStatus.up === null ? '?' : vsoStatus.up ? '✓' : '✗'}
            </span>
          )}
          <AuthActionBar context={{ screen: 'mount', mount: method, authType }} />
          <AuditErrorBadge count={errorCounts?.mountTotal ?? 0} mountPath={method} label={method} />
          <button
            onClick={() => setShowGraph(true)}
            title="View relationship graph"
            className="flex items-center gap-1.5 rounded-md border border-gray-200 bg-white px-2.5 py-1 text-xs font-medium text-gray-600 shadow-sm hover:bg-gray-50 hover:text-[#1563ff]"
          >
            <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" strokeWidth={1.8} stroke="currentColor">
              <circle cx="6" cy="12" r="2" />
              <circle cx="18" cy="6" r="2" />
              <circle cx="18" cy="18" r="2" />
              <path strokeLinecap="round" d="M8 11.2l8-4" />
              <path strokeLinecap="round" d="M8 12.8l8 4" />
            </svg>
            Relationships
          </button>
        </div>
      </div>

      {methodInfo?.description && (
        <AuthMethodMeta description={methodInfo.description} />
      )}

      {/* Tabs */}
      <div className="mb-6 border-b border-gray-200">
        <nav className="-mb-px flex gap-6">
          {tabs.map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setActiveTab(tab)}
              className={`whitespace-nowrap border-b-2 pb-3 text-sm font-medium transition-colors ${
                activeTab === tab
                  ? 'border-[#1563ff] text-[#1563ff]'
                  : 'border-transparent text-gray-500 hover:border-gray-300 hover:text-gray-700'
              }`}
            >
              {tabLabel(tab)}
            </button>
          ))}
        </nav>
      </div>

      {/* Tab content */}
      <div>
        {activeTab === 'Configuration' && (
          <div className="rounded-lg border border-gray-200 bg-white p-6">
            <AuthMethodConfig method={method} authType={authType} />
          </div>
        )}
        {activeTab === 'Method Options' && (
          <div className="rounded-lg border border-gray-200 bg-white p-6">
            <AuthMethodTune method={method} />
          </div>
        )}
        {activeTab === 'Roles' && (
          <RoleList embedded errorCounts={errorCounts} />
        )}
        {activeTab === 'VSO Resources' && authType === 'kubernetes' && (
          <VsoResourcesTab method={method} />
        )}
        {activeTab === 'VSO Logs' && authType === 'kubernetes' && (
          <VsoLogsTab method={method} />
        )}
      </div>
    </div>
  );
}

