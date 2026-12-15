import axios, { AxiosError } from 'axios';
import { rateLimitDelay, recordRateLimit } from './requestBackoff';
import type {
  ActivityResponse, TopResponse, BackendsResponse, ClientDetailResponse, ClientListResponse, ClientQuery, ClientSummary,
} from '../../shared/clientIntelligence';
import type {
  SecretEngine,
  Policy,
  PolicyPath,
  AuthMethod,
  Entity,
  Group,
  GraphData,
  VaultTokenInfo,
  AuthActionConfig,
  AuthActionContext,
  ResolvedAuthAction,
} from '../types';

export const api = axios.create({
  baseURL: '/api',
  withCredentials: true,
});

// Read CSRF token from cookie and attach to state-changing requests
api.interceptors.request.use((reqConfig) => {
  const wait = rateLimitDelay();
  if (wait > 0) {
    throw new AxiosError('Too many requests. Please wait before retrying.', 'ERR_RATE_LIMIT_COOLDOWN', reqConfig, undefined, {
      status: 429, statusText: 'Too Many Requests', config: reqConfig,
      headers: { 'retry-after': String(Math.ceil(wait / 1000)) },
      data: { error: 'Too many requests. Please wait before retrying.' },
    });
  }
  const method = (reqConfig.method || '').toUpperCase();
  if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(method)) {
    const match = document.cookie.match(/(?:^|;\s*)csrf_token=([^;]*)/);
    if (match?.[1]) {
      reqConfig.headers['X-CSRF-Token'] = decodeURIComponent(match[1]);
    }
  }
  return reqConfig;
});

api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response?.status === 429 && error.code !== 'ERR_RATE_LIMIT_COOLDOWN') recordRateLimit(error.response.headers?.['retry-after']);
    if (error.response?.status === 401) {
      // Don't redirect when already on a public page — avoids reload loops
      // during the initial checkAuth call and mid-wizard sessions.
      const path = window.location.pathname;
      const isPublicPage =
        path === '/' ||
        path === '/login' ||
        path === '/about' ||
        path === '/setup' ||
        path.startsWith('/shared/') ||
        path.startsWith('/oidc-callback/');
      if (!isPublicPage) {
        window.location.href = path.startsWith('/security-audit') ? '/login?returnTo=security-audit' : '/login';
      }
    }
    return Promise.reject(error);
  },
);

// ── Auth ──────────────────────────────────────────────────
export async function login(token: string) {
  const { data } = await api.post<{ success: boolean; tokenInfo: Partial<VaultTokenInfo> }>(
    '/auth/login',
    { token },
  );
  return data;
}

export async function logout() {
  const { data } = await api.post<{ success: boolean }>('/auth/logout');
  return data;
}

export async function getMe() {
  const { data } = await api.get<{ tokenInfo: Partial<VaultTokenInfo> }>('/auth/me');
  return data;
}

export async function getOidcAuthUrl(mountPath: string, role: string, redirectUri: string) {
  const { data } = await api.post<{ authUrl: string }>('/auth/oidc/auth-url', {
    mountPath,
    role,
    redirectUri,
  });
  return data;
}

export async function oidcCallback(mountPath: string, code: string, state: string) {
  const { data } = await api.post<{
    success: boolean;
    tokenInfo: Partial<VaultTokenInfo>;
  }>('/auth/oidc/callback', { mountPath, code, state });
  return data;
}

// ── Secrets ───────────────────────────────────────────────
export async function getEngines() {
  const { data } = await api.get<{ engines: SecretEngine[] }>('/secrets/engines');
  return data.engines;
}

export async function listSecrets(path: string) {
  const { data } = await api.get<{ keys: string[]; mount: string; version: number; capabilities?: Record<string, { read: boolean; delete: boolean }> }>(
    `/secrets/list/${path}`,
  );
  return data;
}

export async function readSecret(path: string, version?: number) {
  const qs = version != null ? `?version=${version}` : '';
  const { data } = await api.get<{ keys: string[]; mount: string; version: number; secretVersion?: number; restricted?: boolean; capabilities?: string[]; canDelete?: boolean }>(
    `/secrets/read/${path}${qs}`,
  );
  return data;
}

export async function readSecretValues(path: string, version?: number) {
  const qs = version != null ? `?version=${version}` : '';
  const { data } = await api.get<{ data: Record<string, unknown>; mount: string; version: number }>(
    `/secrets/values/${path}${qs}`,
  );
  return data;
}

export async function restoreSecretVersion(path: string, fromVersion: number) {
  const { data } = await api.post<{ success: boolean }>(
    `/secrets/restore-version/${path}?from=${fromVersion}`,
    {},
  );
  return data;
}

export async function writeSecret(path: string, secretData: Record<string, unknown>) {
  const { data } = await api.post<{ success: boolean; data: unknown }>(
    `/secrets/write/${path}`,
    secretData,
  );
  return data;
}

export async function deleteSecret(path: string) {
  const { data } = await api.delete<{ success: boolean }>(`/secrets/delete/${path}`);
  return data;
}

export interface MoveItemResult {
  source: string;
  destination: string;
  reason?: string;
}

export interface MoveSecretsResult {
  success: boolean;
  moved?: number;
  skipped?: MoveItemResult[];
  conflicts?: MoveItemResult[];
}

export async function moveSecrets(
  source: string,
  destination: string,
  conflict: 'fail' | 'skip' | 'overwrite' = 'fail',
) {
  try {
    const { data } = await api.post<MoveSecretsResult>('/secrets/move', {
      source,
      destination,
      conflict,
    });
    return data;
  } catch (error) {
    if (axios.isAxiosError<MoveSecretsResult>(error) && error.response?.status === 409) {
      return error.response.data;
    }
    throw error;
  }
}


export async function mergeSecret(path: string, secretData: Record<string, unknown>, removeKeys: string[] = []) {
  const { data } = await api.post<{ success: boolean; updatedKeys: string[] }>(
    `/secrets/merge/${path}`,
    secretData,
    { params: { remove: removeKeys }, paramsSerializer: { indexes: null } },
  );
  return data;
}

export async function getSecretMetadata(path: string) {
  const { data } = await api.get<{ data: unknown }>(`/secrets/metadata/${path}`);
  return data;
}

export async function updateSecretMetadata(path: string, custom_metadata: Record<string, string>) {
  const { data } = await api.post<{ success: boolean }>(`/secrets/metadata/${path}`, {
    custom_metadata,
  });
  return data;
}

// ── Policies ──────────────────────────────────────────────
export interface PoliciesListResult {
  policies: string[];
  /** True when the user lacked list-all permission and only their own policies are shown */
  restricted?: boolean;
}

export async function getPolicies(): Promise<PoliciesListResult> {
  const { data } = await api.get<PoliciesListResult>('/policies');
  return data;
}

export async function getPolicy(name: string) {
  const { data } = await api.get<Policy>(`/policies/${name}`);
  return data;
}

export async function updatePolicy(name: string, policy: string) {
  const { data } = await api.put<{ success: boolean; name: string }>(
    `/policies/${encodeURIComponent(name)}`,
    { policy }
  );
  return data;
}

export async function deletePolicy(name: string) {
  const { data } = await api.delete<{ success: boolean; name: string }>(
    `/policies/${encodeURIComponent(name)}`,
  );
  return data;
}

export async function getPolicyPaths(name: string) {
  const { data } = await api.get<{ name: string; paths: PolicyPath[] }>(
    `/policies/${name}/paths`,
  );
  return data;
}

// ── Auth Methods ──────────────────────────────────────────
export async function getAuthMethods() {
  const { data } = await api.get<{ authMethods: AuthMethod[] }>('/auth-methods');
  return data.authMethods;
}

// Public endpoint — uses BFF system token, no user session required.
// Returns only OIDC/JWT methods for the login page. Empty array = token-only mode.
export async function getLoginAuthMethods(): Promise<{ path: string; type: string; defaultRole: string; description: string }[]> {
  try {
    const { data } = await api.get<{ methods: { path: string; type: string; defaultRole: string; description: string }[] }>('/auth/methods');
    return data.methods;
  } catch {
    return [];
  }
}

export async function getRoles(method: string) {
  const { data } = await api.get<{ method: string; type: string; roles: string[] }>(
    `/auth-methods/${method}/roles`,
  );
  return data;
}

export async function getRole(method: string, role: string) {
  const { data } = await api.get<{ method: string; role: string; authType: string; data: Record<string, unknown> }>(
    `/auth-methods/${method}/roles/${role}`,
  );
  return data;
}

export async function generateSecretId(method: string, role: string) {
  const { data } = await api.post<{
    secretId: string;
    accessor: string;
    ttl: number;
    numUses: number;
  }>(
    `/auth-methods/${encodeURIComponent(method)}/roles/${encodeURIComponent(role)}/secret-id`,
    {},
  );
  return data;
}

export interface SecretIdInfo {
  accessor: string;
  creationTime: string | null;
  expirationTime: string | null;
  lastUpdatedTime: string | null;
  numUses: number;
  ttl: number;
  cidrList: string[];
}

export async function listSecretIds(method: string, role: string) {
  const { data } = await api.get<{ secretIds: SecretIdInfo[] }>(
    `/auth-methods/${encodeURIComponent(method)}/roles/${encodeURIComponent(role)}/secret-ids`,
  );
  return data.secretIds;
}

export async function destroySecretId(method: string, role: string, accessor: string) {
  const { data } = await api.delete<{ success: boolean }>(
    `/auth-methods/${encodeURIComponent(method)}/roles/${encodeURIComponent(role)}/secret-ids/${encodeURIComponent(accessor)}`,
  );
  return data;
}

export async function createOrUpdateRole(method: string, role: string, roleData: Record<string, unknown>) {
  const { data } = await api.post<{ success: boolean; method: string; role: string }>(
    `/auth-methods/${encodeURIComponent(method)}/roles/${encodeURIComponent(role)}`,
    roleData,
  );
  return data;
}

export async function deleteRole(method: string, role: string) {
  const { data } = await api.delete<{ success: boolean }>(
    `/auth-methods/${encodeURIComponent(method)}/roles/${encodeURIComponent(role)}`,
  );
  return data;
}

export async function getAuthMethodConfig(method: string) {
  const { data } = await api.get<{ config: Record<string, unknown> }>(
    `/auth-methods/${encodeURIComponent(method)}/config`,
  );
  return data.config;
}

export async function updateAuthMethodConfig(method: string, config: Record<string, unknown>) {
  const { data } = await api.post<{ success: boolean }>(
    `/auth-methods/${encodeURIComponent(method)}/config`,
    config,
  );
  return data;
}

export async function getAuthMethodTune(method: string) {
  const { data } = await api.get<{ tune: Record<string, unknown>; readonly?: boolean }>(
    `/auth-methods/${encodeURIComponent(method)}/tune`,
  );
  return { tune: data.tune, readonly: data.readonly ?? false };
}

export async function getAuthActions(context: AuthActionContext) {
  const { data } = await api.get<{ authType: string; tokens: Record<string, string>; actions: ResolvedAuthAction[] }>('/auth-actions', {
    params: { screen: context.screen, mount: context.mount, role: context.role },
  });
  return data;
}

export async function getAuthActionConfig(scope: AuthActionConfig['scope'], key: string) {
  const { data } = await api.get<AuthActionConfig>('/auth-actions/config', { params: { scope, key } });
  return data;
}

export async function saveAuthActionConfig(value: AuthActionConfig) {
  const { data } = await api.put<AuthActionConfig>('/auth-actions/config', value);
  return data;
}

export async function updateAuthMethodTune(method: string, tune: Record<string, unknown>) {
  const { data } = await api.post<{ success: boolean }>(
    `/auth-methods/${encodeURIComponent(method)}/tune`,
    tune,
  );
  return data;
}

export async function getDevTemplate(method: string, role: string) {
  const { data } = await api.get<{
    content: string;
    rawTemplate: string;
    authType: string;
    isCustomized: boolean;
    canCustomize: boolean;
    templateVars: Record<string, string>;
    enabled: boolean;
  }>(`/auth-methods/${encodeURIComponent(method)}/developer-template`, {
    params: { role },
  });
  return data;
}

export async function updateDevTemplate(method: string, content: string) {
  const { data } = await api.put<{ success: boolean; authType: string }>(
    `/auth-methods/${encodeURIComponent(method)}/developer-template`,
    { content },
  );
  return data;
}

export async function deleteDevTemplate(method: string) {
  const { data } = await api.delete<{ success: boolean; authType: string }>(
    `/auth-methods/${encodeURIComponent(method)}/developer-template`,
  );
  return data;
}

// ── Identity ──────────────────────────────────────────────
export interface EntitySuggestion {
  aliasName: string;
  entityId: string;
  entityName: string;
  mountType: string;
}

export async function getEntitySuggestions() {
  const { data } = await api.get<{ suggestions: EntitySuggestion[] }>('/identity/entity-suggestions');
  return data.suggestions;
}

export async function getEntities() {
  const { data } = await api.get<{ entityIds: string[] }>('/identity/entities');
  return data.entityIds;
}

export async function getEntity(id: string) {
  const { data } = await api.get<{ entity: Entity }>(`/identity/entities/${id}`);
  return data.entity;
}

export async function getGroups() {
  const { data } = await api.get<{ groupIds: string[] }>('/identity/groups');
  return data.groupIds;
}

export async function getEntitiesSummary() {
  const { data } = await api.get<{
    entities: { id: string; name: string; aliasName: string; groupCount: number; policyCount: number }[];
  }>('/identity/entities-summary');
  return data.entities;
}

export async function getGroupsSummary() {
  const { data } = await api.get<{
    groups: { id: string; name: string; memberCount: number; policyCount: number }[];
  }>('/identity/groups-summary');
  return data.groups;
}

export async function resolveNames(entityIds: string[], groupIds: string[]) {
  const params = new URLSearchParams();
  if (entityIds.length) params.set('entityIds', entityIds.join(','));
  if (groupIds.length) params.set('groupIds', groupIds.join(','));
  const { data } = await api.get<{ entityNames: Record<string, string>; groupNames: Record<string, string> }>(
    `/identity/resolve?${params.toString()}`
  );
  return data;
}

export async function getGroup(id: string) {
  const { data } = await api.get<{ group: Group }>(`/identity/groups/${id}`);
  return data.group;
}

// ── Graph ─────────────────────────────────────────────────
export async function getAuthPolicyMap(refresh = false) {
  const { data } = await api.get<GraphData>('/graph/auth-policy-map', {
    params: refresh ? { refresh: 'true' } : undefined,
  });
  return data;
}

export async function getPolicySecretMap(refresh = false) {
  const { data } = await api.get<GraphData>('/graph/policy-secret-map', {
    params: refresh ? { refresh: 'true' } : undefined,
  });
  return data;
}

export async function getIdentityMap(refresh = false) {
  const { data } = await api.get<GraphData>('/graph/identity-map', {
    params: refresh ? { refresh: 'true' } : undefined,
  });
  return data;
}

export async function getUserIdentityMap(options?: { entityName?: string; entityId?: string; groupId?: string }) {
  let url = '/graph/user-identity-map';
  if (options?.entityId) {
    url += `?entityId=${encodeURIComponent(options.entityId)}`;
  } else if (options?.groupId) {
    url += `?groupId=${encodeURIComponent(options.groupId)}`;
  } else if (options?.entityName) {
    url += `?entityName=${encodeURIComponent(options.entityName)}`;
  }
  const { data } = await api.get<GraphData>(url);
  return data;
}

export async function getPolicyRelationshipsMap(refresh = false) {
  const { data } = await api.get<GraphData>('/graph/policy-relationships', {
    params: refresh ? { refresh: 'true' } : undefined,
  });
  return data;
}

export async function getSecretPathRelationships(path: string) {
  const { data } = await api.get<GraphData>('/graph/secret-path-relationships', {
    params: { path },
  });
  return data;
}

// ── Sharing ───────────────────────────────────────────────
export type ShareMode = 'one-time' | 'otp' | 'auth-login';

export async function createSharedSecret(
  encrypted: string,
  expiration: number,
  oneTime: boolean,
  shareMode: ShareMode = 'one-time',
  otpCode?: string,
  maxViews?: number,
) {
  const { data } = await api.post<{ id: string; expiresAt: string; shareMode: ShareMode }>(
    '/sharing',
    { encrypted, expiration, oneTime, shareMode, otpCode, maxViews },
  );
  return data;
}

export async function getSharedSecret(id: string) {
  const { data } = await api.get<{
    encrypted?: string;
    createdAt: string;
    expiresAt: string;
    oneTime?: boolean;
    shareMode: ShareMode;
    requiresAuth?: boolean;
    requiresOtp?: boolean;
    maxViews?: number;
    viewCount?: number;
  }>(`/sharing/${id}`);
  return data;
}

export async function unlockSharedSecret(id: string, payload: { otpCode?: string; authToken?: string }) {
  const { data } = await api.post<{
    encrypted: string;
    createdAt: string;
    expiresAt: string;
    oneTime: boolean;
    shareMode: ShareMode;
    maxViews?: number;
    viewCount?: number;
  }>(`/sharing/${id}/unlock`, payload);
  return data;
}

export async function deleteSharedSecret(id: string) {
  const { data } = await api.delete<{ success: boolean }>(`/sharing/${id}`);
  return data;
}

// ── Sharing Config ────────────────────────────────────────
export interface SharingConfig {
  enableOneTime: boolean;
  enableOtp: boolean;
  enableAuthLogin: boolean;
  allowCustomViewCount: boolean;
}

export async function getSharingConfig() {
  const { data } = await api.get<SharingConfig>('/vaultlens-audit/sharing-config');
  return data;
}

export async function updateSharingConfig(config: SharingConfig) {
  const { data } = await api.put<{ success: boolean }>('/vaultlens-audit/sharing-config', config);
  return data;
}

// ── Policies Config ───────────────────────────────────────
export interface PoliciesConfig {
  allowIdentityPolicyFallback: boolean;
}

export async function getPoliciesConfig() {
  const { data } = await api.get<PoliciesConfig>('/vaultlens-audit/policies-config');
  return data;
}

export async function updatePoliciesConfig(config: PoliciesConfig) {
  const { data } = await api.put<{ success: boolean }>('/vaultlens-audit/policies-config', config);
  return data;
}

// ── Auth Methods Config ─────────────────────────────────
export interface AuthMethodsConfig {
  enableDevIntegrationGuides: boolean;
  enableVsoResources: boolean;
  enableVsoLogs: boolean;
}

export async function getAuthMethodsConfig() {
  const { data } = await api.get<AuthMethodsConfig>('/vaultlens-audit/auth-methods-config');
  return data;
}

export async function getVsoStatus(method: string) {
  const { data } = await api.get<{ configured: boolean; hasLabel: boolean; up: boolean | null }>(
    `/auth-methods/${encodeURIComponent(method)}/vso-status`,
  );
  return data;
}

export async function updateAuthMethodsConfig(config: AuthMethodsConfig) {
  const { data } = await api.put<{ success: boolean }>('/vaultlens-audit/auth-methods-config', config);
  return data;
}

export type VsoHealth = 'healthy' | 'warning' | 'error' | 'unknown';

export interface VsoCondition {
  type: string;
  status: string;
  reason?: string;
  message?: string;
  lastTransitionTime?: string;
}

export interface VsoIssue {
  severity: 'error' | 'warning';
  message: string;
}

export interface VsoResourceRow {
  kind: string;
  resource: string;
  namespace?: string;
  name: string;
  createdAt?: string;
  status?: string;
  health: VsoHealth;
  conditions?: VsoCondition[];
  vaultAuthRef?: { name: string; namespace?: string };
  vaultConnectionRef?: { name: string; namespace?: string };
  authMount?: string;
  role?: string;
  serviceAccount?: string;
  secretMount?: string;
  path?: string;
  destinationSecret?: { name: string; namespace?: string; create?: boolean };
  issues?: VsoIssue[];
}

export interface VsoResourceList {
  resources: VsoResourceRow[];
  supportedKinds: Array<{ kind: string; resource: string }>;
}

export interface VsoResourceDetail {
  yaml: string;
  fullYaml: string;
  row: VsoResourceRow;
}

export async function listVsoResources(method: string, role?: string) {
  const { data } = await api.get<VsoResourceList>(
    `/auth-methods/${encodeURIComponent(method)}/vso-resources`,
    { params: role ? { role } : undefined },
  );
  return data;
}

export async function getVsoResource(
  method: string,
  row: Pick<VsoResourceRow, 'kind' | 'resource' | 'namespace' | 'name'>,
) {
  const namespace = row.namespace ? encodeURIComponent(row.namespace) : '_';
  const { data } = await api.get<VsoResourceDetail>(
    `/auth-methods/${encodeURIComponent(method)}/vso-resources/${encodeURIComponent(row.kind)}/${encodeURIComponent(row.resource)}/${namespace}/${encodeURIComponent(row.name)}`,
  );
  return data;
}

export interface VsoLogPod {
  name: string;
  namespace: string;
  startedAt?: string;
}

export interface VsoLogs {
  pods: VsoLogPod[];
  selectedPod: string | null;
  lines: string[];
}

export async function getVsoLogs(method: string, options: { pod?: string; tailLines?: number } = {}) {
  const { data } = await api.get<VsoLogs>(
    `/auth-methods/${encodeURIComponent(method)}/vso-logs`,
    { params: options },
  );
  return data;
}

// ── Secrets Config ────────────────────────────────────────
export interface SecretsAuditConfig {
  auditMetadataOnWrite: boolean;
}

export async function getSecretsAuditConfig() {
  const { data } = await api.get<SecretsAuditConfig>('/vaultlens-audit/secrets-audit-config');
  return data;
}

export async function updateSecretsAuditConfig(config: SecretsAuditConfig) {
  const { data } = await api.put<SecretsAuditConfig>('/vaultlens-audit/secrets-audit-config', config);
  return data;
}

// ── VaultLens Audit ───────────────────────────────────────
export interface VaultLensAuditEntry {
  timestamp: string;
  action: string;
  status?: 'success' | 'failure';
  actor?: string;
  target?: string;
  details?: Record<string, string | number | boolean | null>;
  clientIp?: string;
}

export async function getVaultLensAuditLogs(params?: { from?: string; to?: string; limit?: number; offset?: number }) {
  const { data } = await api.get<{ entries: VaultLensAuditEntry[]; total: number }>(
    '/vaultlens-audit/logs',
    { params },
  );
  return data;
}

export async function getVaultLensAuditDates() {
  const { data } = await api.get<{ dates: string[] }>('/vaultlens-audit/dates');
  return data.dates;
}

// ── Permissions ───────────────────────────────────────────
export interface PermissionTestResult {
  allowed: boolean;
  capabilities: string[];
  path: string;
  operation: string;
  nodes: import('../types').GraphNode[];
  edges: import('../types').GraphEdge[];
}

export async function testPermissions(paths: string[]) {
  const { data } = await api.post<{ results: Record<string, string[]> }>(
    '/permissions/test',
    { paths },
  );
  return data.results;
}

export async function testEntityPermissions(
  path: string,
  operation: string,
  entityId?: string,
) {
  const { data } = await api.post<PermissionTestResult>(
    '/permissions/test-entity',
    { entityId, path, operation },
  );
  return data;
}

// ── Audit ─────────────────────────────────────────────────
export interface AuditLogEntry {
  requestId: string;
  time: string;
  operation: string;
  path: string;
  mountType: string;
  mountPoint: string;
  displayName: string;
  entityId: string;
  policies: string[];
  clientTokenAccessor: string;
  remoteAddress: string;
  error: string;
  requestData: Record<string, unknown> | null;
  responseData: Record<string, unknown> | null;
  hasResponse: boolean;
}

export interface AuditDevice {
  path: string;
  type: string;
  description: string;
  options: Record<string, string>;
  local: boolean;
}

export interface AuditSourceInfo {
  source: 'file' | 'socket';
  socket: {
    enabled: boolean;
    listening: boolean;
    port: number;
    host: string;
    connectedClients: number;
    totalEventsReceived: number;
    bufferSize: number;
    firstEventAt: string | null;
    lastEventAt: string | null;
  };
}

export async function getAuditSource(): Promise<AuditSourceInfo> {
  const { data } = await api.get<AuditSourceInfo>('/audit/source');
  return data;
}

export async function getAuditMemoryEstimate(): Promise<{ bytes: number }> {
  const { data } = await api.get<{ bytes: number }>('/audit/memory-estimate');
  return data;
}

export async function getAuditDevices(): Promise<AuditDevice[]> {
  const { data } = await api.get<{ devices: AuditDevice[] }>('/audit/devices');
  return data.devices;
}

export async function getAuditLogs(params?: {
  offset?: number;
  limit?: number;
  search?: string;
  operation?: string;
  mountType?: string;
  mountPath?: string;
  role?: string;
  errorOnly?: boolean;
}) {
  const query = new URLSearchParams();
  if (params?.offset) query.set('offset', String(params.offset));
  if (params?.limit) query.set('limit', String(params.limit));
  if (params?.search) query.set('search', params.search);
  if (params?.operation) query.set('operation', params.operation);
  if (params?.mountType) query.set('mountType', params.mountType);
  if (params?.mountPath) query.set('mountPath', params.mountPath);
  if (params?.role) query.set('role', params.role);
  if (params?.errorOnly) query.set('errorOnly', 'true');
  const qs = query.toString();
  const { data } = await api.get<{ entries: AuditLogEntry[]; total: number; offset: number; limit: number }>(
    `/audit/logs${qs ? `?${qs}` : ''}`,
  );
  return data;
}

export interface AuditErrorCounts {
  mountTotal: number;
  byRole: Record<string, number>;
}

export async function getAuditErrorCounts(mountPath: string): Promise<AuditErrorCounts> {
  const { data } = await api.get<AuditErrorCounts>(
    `/audit/error-counts?mountPath=${encodeURIComponent(mountPath)}`,
  );
  return data;
}

/**
 * Subscribes to live audit-update notifications (Server-Sent Events).
 * `onUpdate` fires when new audit errors have arrived — already debounced
 * server-side, so callers can just refetch without their own throttling.
 * Returns an unsubscribe function.
 */
export function subscribeToAuditUpdates(onUpdate: () => void): () => void {
  const source = new EventSource('/api/audit/events', { withCredentials: true });
  source.onmessage = () => onUpdate();
  return () => source.close();
}

// ── Secrets Engines Management ────────────────────────────
export async function enableSecretsEngine(
  path: string,
  type: string,
  description: string,
  options?: Record<string, string>,
) {
  const { data } = await api.post<{ success: boolean }>('/secrets/engines/enable', {
    path,
    type,
    description,
    options,
  });
  return data;
}

export async function disableSecretsEngine(path: string) {
  // path is the mount name without trailing slash
  const cleanPath = path.replace(/\/$/, '');
  const { data } = await api.delete<{ success: boolean }>(`/secrets/engines/${encodeURIComponent(cleanPath)}`);
  return data;
}

export async function getAccessiblePaths() {
  const { data } = await api.get<{ paths: string[] }>('/secrets/accessible-paths');
  return data.paths;
}

// ── Rotation ──────────────────────────────────────────────
export interface RotationEntry {
  path: string;
  mount: string;
  rotateInterval: string;
  rotateIntervalMs: number;
  rotateFormat: string;           // default charset
  rotateKeys: string[];           // keys configured to rotate (empty = all)
  keyFormats: Record<string, string>; // per-key charset overrides
  lastRotated: string | null;
  nextRotation: string;
  secretKeys: string[];           // all keys present in the secret
}

export async function getRotationEntries() {
  const { data } = await api.get<{
    entries: RotationEntry[];
    grouped: Record<string, RotationEntry[]>;
    total: number;
  }>('/rotation');
  return data;
}

export async function rotateSecret(path: string, keys?: string[], length?: number) {
  const { data } = await api.post<{
    success: boolean;
    path: string;
    rotatedKeys: string[];
    rotatedAt: string;
  }>('/rotation/rotate', { path, keys, length });
  return data;
}

export async function getRotationStatus() {
  const { data } = await api.get<{
    schedulerRunning: boolean;
    lastCheck: string | null;
    nextCheck: string | null;
  }>('/rotation/status');
  return data;
}

export async function configureRotation(params: {
  path: string;
  rotateInterval: string;
  rotateKeys?: string;
  rotateFormat?: string;
}) {
  const { data } = await api.post<{ success: boolean; path: string }>('/rotation/configure', params);
  return data;
}

export async function removeRotationRegistration(path: string) {
  const { data } = await api.delete<{ success: boolean; path: string }>(
    `/rotation/registration?path=${encodeURIComponent(path)}`
  );
  return data;
}

// ── Backup ────────────────────────────────────────────────
export interface BackupEntry {
  filename: string;
  size: number;
  createdAt: string;
  type: 'snapshot' | 'legacy-json' | 'kv-json' | 'app-json';
}

export async function createKvBackup() {
  const { data } = await api.post<{
    success: boolean;
    filename: string;
    size: number;
    createdAt: string;
    secretCount: number;
  }>('/backup/kv-create', {});
  return data;
}

export async function restoreKvBackup(filename: string) {
  const { data } = await api.post<{
    success: boolean;
    filename: string;
    restoredCount: number;
    failedCount: number;
  }>('/backup/kv-restore', { filename });
  return data;
}

export async function getBackupStatus() {
  const { data } = await api.get<{ raftAvailable: boolean }>('/backup/status');
  return data;
}

export async function uploadAppBackup(file: File) {
  const form = new FormData();
  form.append('file', file);
  try {
    const { data } = await api.post<{ success: boolean; filename: string }>('/backup/app-upload', form);
    return data;
  } catch (e) {
    const msg = (e as { response?: { data?: { error?: string } } }).response?.data?.error;
    throw msg ? new Error(msg) : e;
  }
}

export async function createAppBackup() {
  const { data } = await api.post<{
    success: boolean;
    filename: string;
    size: number;
    createdAt: string;
    sectionCount: number;
  }>('/backup/app-create', {});
  return data;
}

export async function restoreAppBackup(filename: string) {
  const { data } = await api.post<{
    success: boolean;
    filename: string;
    restoredSections: number;
    restoredBlobs: number;
    restoredDevGuides: number;
  }>('/backup/app-restore', { filename });
  return data;
}

export async function createBackup() {
  const { data } = await api.post<{
    success: boolean;
    filename: string;
    size: number;
    createdAt: string;
  }>('/backup/create', {});
  return data;
}

export async function listBackups() {
  const { data } = await api.get<{ backups: BackupEntry[] }>('/backup/list');
  return data.backups;
}

export async function restoreBackup(filename: string) {
  const { data } = await api.post<{
    success: boolean;
    filename: string;
  }>('/backup/restore', { filename });
  return data;
}

export async function deleteBackup(filename: string) {
  const { data } = await api.delete<{ success: boolean }>(`/backup/${encodeURIComponent(filename)}`);
  return data;
}

export function downloadBackup(filename: string): void {
  const a = document.createElement('a');
  a.href = `/api/backup/download/${encodeURIComponent(filename)}`;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

export async function getBackupSchedule() {
  const { data } = await api.get<{
    enabled: boolean;
    cron: string;
    vaultBackup: boolean;
    appBackup: boolean;
    lastBackup: string | null;
    nextBackup: string | null;
  }>('/backup/schedule');
  return data;
}

export async function updateBackupSchedule(enabled: boolean, cron: string, vaultBackup: boolean, appBackup: boolean) {
  const { data } = await api.put<{
    enabled: boolean;
    cron: string;
    vaultBackup: boolean;
    appBackup: boolean;
    lastBackup: string | null;
    nextBackup: string | null;
  }>('/backup/schedule', { enabled, cron, vaultBackup, appBackup });
  return data;
}

// ── Hooks (Webhooks) ──────────────────────────────────────
export interface WebhookConfig {
  id: string;
  name: string;
  secretPath: string;
  endpoint: string;
  enabled: boolean;
  createdAt: string;
  lastTriggered: string | null;
  triggerCount: number;
  matchFields: string[];
  matchValues: Record<string, string>;
}

export async function getHooks() {
  const { data } = await api.get<{ hooks: WebhookConfig[] }>('/hooks');
  return data.hooks;
}

export async function createHook(
  name: string,
  secretPath: string,
  endpoint: string,
  matchFields?: string[],
  matchValues?: Record<string, string>,
) {
  const { data } = await api.post<WebhookConfig>('/hooks', { name, secretPath, endpoint, matchFields, matchValues });
  return data;
}

export async function updateHook(id: string, updates: Partial<{ name: string; secretPath: string; endpoint: string; enabled: boolean; matchFields: string[]; matchValues: Record<string, string> }>) {
  const { data } = await api.put<WebhookConfig>(`/hooks/${id}`, updates);
  return data;
}

export async function deleteHook(id: string) {
  const { data } = await api.delete<{ success: boolean }>(`/hooks/${id}`);
  return data;
}

export async function testHook(id: string) {
  const { data } = await api.post<{ success: boolean; statusCode: number; error?: string }>(`/hooks/${id}/test`, {});
  return data;
}

// ── Admin Health ──────────────────────────────────────────
export interface AdminHealth {
  app: {
    version: string;
    nodeEnv: string;
    uptimeSeconds: number;
    pid: number;
    nodeVersion: string;
  };
  resources: {
    memory: { rss: number; heapTotal: number; heapUsed: number; external: number; arrayBuffers: number };
    loadAvg: [number, number, number];
    cpuCount: number;
    totalMemBytes: number;
    freeMemBytes: number;
  };
  config: Record<string, unknown>;
  vaultAuthIdentity: {
    source: 'kubernetes' | 'static' | 'approle' | 'none';
    configured: boolean;
    kubernetesAuthRole?: string;
    kubernetesAuthMount?: string;
    token?: {
      displayName: string;
      entityId: string;
      policies: string[];
      identityPolicies: string[];
      ttl: number;
      type: string;
    };
    tokenError?: string;
  };
  awsIdentity: {
    region: string;
    manuallyConfiguredRole?: string;
    callerIdentity: { arn: string; accountId: string; userId: string } | null;
  } | null;
  backgroundJobs: {
    auditSocket: {
      enabled: boolean;
      listening: boolean;
      port: number;
      host: string;
      connectedClients: number;
      totalEventsReceived: number;
      bufferSize: number;
      firstEventAt: string | null;
      lastEventAt: string | null;
    };
    graphCacheSize: number;
  };
}

export async function getAdminHealth() {
  const { data } = await api.get<AdminHealth>('/admin/health');
  return data;
}

// ── Sys Info ──────────────────────────────────────────────
export async function getVaultHealth() {
  const { data } = await api.get<Record<string, unknown>>('/sys/health');
  return data;
}

export async function getVaultSealStatus() {
  const { data } = await api.get<Record<string, unknown>>('/sys/seal-status');
  return data;
}

export async function getVaultLeader() {
  const { data } = await api.get<Record<string, unknown>>('/sys/leader');
  return data;
}

export async function getVaultMetrics() {
  const { data } = await api.get<Record<string, unknown>>('/sys/metrics');
  return data;
}

// ── System Token Setup ────────────────────────────────────
export interface SysTokenStatus {
  hasSystemToken: boolean;
  source: 'kubernetes' | 'static' | 'approle' | 'none';
  approleConfigured: boolean;
  servicesEnabled: boolean;
}

export async function getSysTokenStatus() {
  const { data } = await api.get<SysTokenStatus>('/sys-token-setup/status');
  return data;
}

export async function checkSysTokenPermissions() {
  const { data } = await api.post<{
    canCreate: boolean;
    approleEnabled: boolean;
    missingCapabilities: string[];
    willCreate: { policy: string; approleRole: string; approleMount: string };
  }>('/sys-token-setup/check-permissions', {});
  return data;
}

export async function previewSysTokenSetup() {
  const { data } = await api.get<{
    policy: { name: string; hcl: string };
    approleRole: { name: string; mount: string; tokenTtl: string; tokenMaxTtl: string; policies: string[] };
    auditSocketEnabled: boolean;
    auditSocketVaultAddress?: string;
  }>('/sys-token-setup/preview');
  return data;
}

export async function createAppRole() {
  const { data } = await api.post<{ success: boolean; message: string }>(
    '/sys-token-setup/create-approle', {}
  );
  return data;
}

export async function testAppRole() {
  const { data } = await api.post<{
    success: boolean;
    message: string;
    policies: string[];
    tokenTtl: number;
  }>('/sys-token-setup/test-approle', {});
  return data;
}

export async function registerAuditSocket() {
  const { data } = await api.post<{ success: boolean; message: string }>(
    '/audit/register-socket', {}
  );
  return data;
}

export async function deregisterAuditSocket() {
  const { data } = await api.delete<{ success: boolean; message: string }>(
    '/audit/socket'
  );
  return data;
}

export async function deleteAppRole() {
  const { data } = await api.delete<{ success: boolean; message: string }>(
    '/sys-token-setup/approle'
  );
  return data;
}

// ── Setup Health Check ────────────────────────────────────────────────────────
export interface SetupHealthIssue {
  type: 'missing' | 'outdated';
  item: 'system-policy' | 'admin-policy' | 'approle-role' | 'audit-socket';
  name: string;
  description: string;
  expectedHcl?: string;
}

export interface SetupHealthCheck {
  healthy: boolean;
  issues: SetupHealthIssue[];
}

export async function getSetupHealthCheck(): Promise<SetupHealthCheck> {
  const { data } = await api.get<SetupHealthCheck>('/sys-token-setup/health-check');
  return data;
}

export async function repairSetup(issues: SetupHealthIssue[]): Promise<{ success: boolean; message: string }> {
  const { data } = await api.post<{ success: boolean; message: string }>(
    '/sys-token-setup/repair',
    { issues }
  );
  return data;
}

export async function getVaultHostInfo() {
  const { data } = await api.get<Record<string, unknown>>('/sys/host-info');
  return data;
}

export async function getVaultInternalCounters() {
  const { data } = await api.get<{
    tokens: Record<string, unknown>;
    entities: Record<string, unknown>;
    requests: Record<string, unknown>;
  }>('/sys/internal-counters');
  return data;
}

// ── Changelog ─────────────────────────────────────────────
export interface ChangelogEntry {
  date: string;
  highlights: string[];
  sections: {
    New?: { title: string; description: string }[];
    Improved?: { title: string; description: string }[];
    Fixed?: { title: string; description: string }[];
  };
}

export async function getChangelog(): Promise<Record<string, ChangelogEntry>> {
  const { data } = await api.get<Record<string, ChangelogEntry>>('/sys/changelog');
  return data;
}

// Configuration snapshot audit (separate from Vault request audit logs).
export async function getSecurityAuditRuns() {
  const {data} = await api.get<{runs: import('../../shared/securityAudit').AuditRun[]}>('/security-audit/runs'); return data.runs;
}
export async function getSecurityAuditRun(id: string) {
  const {data} = await api.get<import('../../shared/securityAudit').AuditDetail>(`/security-audit/runs/${encodeURIComponent(id)}`); return data;
}
export async function startSecurityAudit(collectionOptions?: {workers:number;retries:number;requestsPerSecond:number;retryBackoffMs:number;timeoutMs?:number;maxDurationMs?:number;maxObjects?:number;namespaceFilters?:string[];policyFilters?:string[];authMountFilters?:string[];authTypeFilters?:string[];skipIdentity?:boolean;redactPolicySource?:boolean;recursiveNamespaces?:boolean;namespace?:string}, controls?:{baselineYaml:string;exceptionsYaml:string}) {
  const {data} = await api.post<{id: string}>('/security-audit/runs', {collectionOptions,...controls}); return data;
}

export async function getAuditRules() {
  const {data}=await api.get<import('../../shared/auditRules').SettingsView>('/security-audit/rules');return data;
}
export async function saveAuditRules(settings: import('../../shared/auditRules').RuleSettings) {
  const {data}=await api.put<import('../../shared/auditRules').SettingsView>('/security-audit/rules',settings);return data;
}

export async function getSecurityAuditDiff(oldId: string, newId: string) {
  const {data}=await api.get<import('../../shared/securityAudit').AuditDiff>('/security-audit/diff', {params:{old:oldId,new:newId}});
  return data;
}

export async function downloadSecurityAudit(id: string, format: string, redactPolicySource = false): Promise<Blob> {
  const response=await api.get<Blob>(`/security-audit/runs/${encodeURIComponent(id)}/export`,{params:{format,redactPolicySource},responseType:'blob'});
  return response.data;
}

export async function reanalyzeSecurityAudit(sourceRunId:string,controls?:{baselineYaml:string;exceptionsYaml:string}) {
  const {data}=await api.post<{id:string}>('/security-audit/runs',{sourceRunId,...controls});return data;
}

export async function getSecurityAuditBaseline(id:string):Promise<string> {
  const {data}=await api.get(`/security-audit/runs/${encodeURIComponent(id)}/baseline`);
  return JSON.stringify(data,null,2);
}

export async function importPythonAudit(file:File):Promise<{id:string}> {
  const {data}=await api.post<{id:string}>('/security-audit/imports/python',file,{headers:{'Content-Type':'application/octet-stream'}});
  return data;
}

export async function resumeSecurityAudit(resumeRunId:string,checkpointMaxAgeMs:number,controls:{baselineYaml:string;exceptionsYaml:string}) {
  const {data}=await api.post<{id:string}>('/security-audit/runs',{resumeRunId,checkpointMaxAgeMs,...controls});return data;
}

export async function refreshSecurityAudit(refreshRunId:string,refreshSources:string[],controls:{baselineYaml:string;exceptionsYaml:string}) {
  const {data}=await api.post<{id:string}>('/security-audit/runs',{refreshRunId,refreshSources,...controls});return data;
}

export async function getAuditObjectExceptions() {
  const {data}=await api.get<import('../../shared/securityAudit').AuditException[]>('/security-audit/exceptions');return data;
}
export async function createAuditObjectException(input:{runId:string;findingIndex:number;owner:string;reason:string;expires:string}) {
  const {data}=await api.post<import('../../shared/securityAudit').AuditException>('/security-audit/exceptions',input);return data;
}
export async function removeAuditObjectException(id:string) {
  await api.delete(`/security-audit/exceptions/${encodeURIComponent(id)}`);
}

export type AuditExceptionInput = Pick<import('../../shared/securityAudit').AuditException,'rule_id'|'namespace'|'object_path'|'owner'|'reason'|'expires'|'name'|'enabled'|'object_type'|'match'>;
export async function saveAuditObjectException(input:AuditExceptionInput,id?:string) {
  const url='/security-audit/exceptions'+(id?`/${encodeURIComponent(id)}`:'');
  const {data}=id?await api.put(url,input):await api.post(url,input);return data;
}

export async function deleteSecurityAuditRuns(ids:string[]) {
  const {data}=await api.delete<{deleted:number}>('/security-audit/runs',{data:{ids}});return data;
}

export async function getAuditInventory() {
  const { data } = await api.get<import('../../shared/securityAudit').AuditInventoryView>('/security-audit/inventory');
  return data;
}
export async function updateAuditInventory(collectionOptions: Record<string, unknown>, analyze: boolean) {
  const { data } = await api.post<{ id: string }>('/security-audit/runs', { collectionOptions, collectOnly: !analyze });
  return data;
}
export async function analyzeAuditSnapshot(sourceSnapshotId: string) {
  const { data } = await api.post<{ id: string }>('/security-audit/runs', { sourceSnapshotId });
  return data;
}
export async function getSavedAuditSnapshot(id: string) {
  const { data } = await api.get<{info: import('../../shared/securityAudit').SavedAuditSnapshot; snapshot: import('../../shared/securityAudit').AuditSnapshot}>(`/security-audit/snapshots/${encodeURIComponent(id)}`);
  return data;
}

export async function getAuditRetention() {
  const { data } = await api.get<{enabled: boolean; maxRuns: number}>('/security-audit/retention');
  return data;
}
export async function setAuditRetention(enabled: boolean) {
  const { data } = await api.put<{enabled: boolean; maxRuns: number; deleted: number}>('/security-audit/retention', { enabled });
  return data;
}

export async function toggleAuditException(id: string, enabled: boolean) {
 const {data}=await api.patch(`/security-audit/exceptions/${encodeURIComponent(id)}/enabled`,{enabled});return data;
}

// PKI catalog shares the VaultLens session and CSRF transport.
export async function pkiSelectCertificates(query: import('../../shared/pki').PkiQuery) { return (await api.post<{certificates: import('../../shared/pkiBatch').PkiBatchRef[]}>('/pki/selection', query)).data; }
export async function pkiBatchPreview(action: import('../../shared/pkiBatch').PkiBatchAction, certificates: import('../../shared/pkiBatch').PkiBatchRef[]) { return (await api.post<{items: import('../../shared/pkiBatch').PkiBatchPreview[]}>('/pki/batch/preview', {action, certificates})).data; }
export async function pkiBatchItem(action: import('../../shared/pkiBatch').PkiBatchAction, certificate: import('../../shared/pkiBatch').PkiBatchRef) { return (await api.post<{status:string;pem?:string}>('/pki/batch/item', {action,certificate,confirm:action})).data; }
export async function pkiSources() { return (await api.get<{ sources: import('../../shared/pki').PkiSource[]; namespace: string }>('/pki/sources')).data; }
export async function pkiQuery(query: import('../../shared/pki').PkiQuery) { return (await api.post<{ certificates: import('../../shared/pki').CertificateRecord[]; total: number; summary: import('../../shared/pki').PkiSummary; nextCursor: string | null }>('/pki/query', query)).data; }
export async function pkiCertificate(id: number) { return (await api.get<{ certificate: import('../../shared/pki').CertificateRecord; pem: string; issuer: { pem: string; subject: string } | null; issuerCertificate?: import("../../shared/pkiPem").IssuerCertificateInfo | null; issuerState: string; chain?: import("../../shared/pkiPem").CertificateChain; conflicts: { observations: {observedFingerprint:string;firstSeen:string;lastSeen:string;observations:number}[]; truncated: boolean } }>(`/pki/certificates/${id}`)).data; }
export async function pkiJobs() { return (await api.get<{ jobs: import('../../shared/pki').PkiJob[] }>('/pki/jobs')).data; }
export async function pkiCollect(sources: string[]) { return (await api.post('/pki/jobs', { sources })).data; }
export async function pkiJobAction(id: string, action: 'pause' | 'resume') { return (await api.post(`/pki/jobs/${encodeURIComponent(id)}/${action}`)).data; }

export async function pkiJobDetails(id:string) { return (await api.get<import('../../shared/pki').PkiJobDetails>(`/pki/jobs/${encodeURIComponent(id)}`)).data; }
export async function pkiEngine(mount:string,section='overview',ref?:string,source?:string,offset=0){return (await api.get<import('../../shared/pkiEngine').PkiEngineResult>('/pki-engine',{params:{mount,section,ref,source,offset}})).data;}

export async function pkiEngineAction(input: {mount:string;source:string;action:string;ref?:string;mode?:string;fields:Record<string,unknown>;confirm?:string}) { return (await api.post<import("../../shared/pkiEngine").PkiEngineResult>("/pki-engine",input)).data; }

export async function pkiEngineLookup(mount:string,source:string,section:'roles'|'issuers',query:string,signal:AbortSignal) {
  return (await api.get<import('../../shared/pkiEngine').PkiEngineResult>('/pki-engine',{params:{mount,source,section,lookup:true,query},signal})).data;
}

export async function pkiCheckSource(id: string) {
  return (await api.get<import('../../shared/pki').PkiSourceCheck>(`/pki/sources/${encodeURIComponent(id)}/check`)).data;
}

// ── Client Intelligence ───────────────────────────────────────────────────────
function ciParams(q: Partial<ClientQuery>): URLSearchParams {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== '' && v !== false) p.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
  return p;
}

export async function getClientSummary(days: number, exclusions?: ClientQuery['exclusions']): Promise<ClientSummary> {
  return (await api.get<ClientSummary>(`/client-intelligence/summary?${ciParams({ days, exclusions })}`)).data;
}
export async function getClients(q: Partial<ClientQuery>): Promise<ClientListResponse> {
  return (await api.get<ClientListResponse>(`/client-intelligence/clients?${ciParams(q)}`)).data;
}
type ClientOptions = { clients: { id: string; name: string; mount?: string }[]; auths: { id: string; name: string; detail?: string }[]; roles: { id: string; name: string; detail?: string }[]; ips: string[] };
export async function getClientOptions(days: number): Promise<ClientOptions> {
  return (await api.get<ClientOptions>('/client-intelligence/options', { params: { days } })).data;
}
export async function getClientBackends(days: number, exclusions?: ClientQuery['exclusions']): Promise<BackendsResponse> {
  return (await api.get<BackendsResponse>(`/client-intelligence/backends?${ciParams({ days, exclusions })}`)).data;
}
export async function getClientActivity(days: number, backend?: string, bucket: 'day' | 'hour' = 'day', exclusions?: ClientQuery['exclusions']): Promise<ActivityResponse> {
  const p = ciParams({ days, backend, exclusions }); p.set('bucket', bucket);
  return (await api.get<ActivityResponse>(`/client-intelligence/activity?${p}`)).data;
}
export async function getClientTop(days: number, exclusions?: ClientQuery['exclusions']): Promise<TopResponse> {
  return (await api.get<TopResponse>(`/client-intelligence/top?${ciParams({ days, exclusions })}`)).data;
}
export async function downloadTopExport(days: number, format: 'csv' | 'json', exclusions?: ClientQuery['exclusions']): Promise<void> {
  const p = ciParams({ days, exclusions, limit: 1000 }); p.set('format', format);
  const res = await api.get<Blob>(`/client-intelligence/top/export?${p}`, { responseType: 'blob' });
  const url = URL.createObjectURL(res.data);
  const a = document.createElement('a');
  a.href = url;
  a.download = `vault-top-callers-${new Date().toISOString().slice(0, 10)}.${format}`;
  a.click();
  URL.revokeObjectURL(url);
}
export async function getClientDetail(id: string, days: number, exclusions?: ClientQuery['exclusions']): Promise<ClientDetailResponse> {
  return (await api.get<ClientDetailResponse>(`/client-intelligence/clients/${encodeURIComponent(id)}?${ciParams({ days, exclusions })}`)).data;
}
/** Downloads the current filtered inventory; throws with the server message on failure. */
export async function downloadClientExport(q: Partial<ClientQuery>, format: 'csv' | 'json' | 'html', bucket?: 'hour' | 'day'): Promise<{ partial: boolean }> {
  const p = ciParams({ ...q, offset: undefined, limit: undefined });
  p.set('format', format);
  if (bucket) p.set('bucket', bucket);
  const res = await api.get<Blob>(`/client-intelligence/export?${p}`, { responseType: 'blob' });
  const url = URL.createObjectURL(res.data);
  const a = document.createElement('a');
  a.href = url;
  a.download = `vault-clients-${new Date().toISOString().slice(0, 10)}.${format}`;
  a.click();
  URL.revokeObjectURL(url);
  return { partial: res.headers['x-export-partial'] === 'true' };
}
