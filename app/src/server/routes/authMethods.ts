import { Router, Response, NextFunction } from 'express';
import fs from 'node:fs';
import { config } from '../config/index.js';
import { VaultClient, VaultError } from '../lib/vaultClient.js';
import { authMiddleware } from '../middleware/auth.js';
import { requireAdmin } from '../middleware/requireAdmin.js';
import { getConfigStorage } from '../lib/config-storage/index.js';
import { authMethodOperationsTotal } from '../lib/metrics.js';
import {
  getTemplate,
  saveTemplateOverride as saveTemplateToDisk,
  substituteTemplate,
  deleteTemplateOverride,
} from '../lib/devIntegrationLoader.js';
import { defaultTemplates } from '../lib/devIntegrationTemplates.js';
import { readAuthMethodsConfig } from './vaultlens-audit.js';
import {
  KubernetesError,
  VSO_RESOURCES,
  getVsoResource,
  listVsoResources,
  listOperatorPods,
  getPodLogs,
} from '../lib/kubernetesClient.js';
import { updateVsoTargets, getVsoStatus } from '../lib/vsoDiscovery.js';
import type { AuthenticatedRequest } from '../types/index.js';

const router = Router();
const vaultClient = new VaultClient(config.vaultAddr, config.vaultSkipTlsVerify);

function readServiceAccountIdentity(): { serviceAccount?: string; namespace?: string; iamRole?: string } {
  const tokenPath = config.vaultK8sTokenPath;
  const basePath = tokenPath.replace(/[/\\]token$/, '');
  const read = (fileName: string): string | undefined => {
    try {
      const value = fs.readFileSync(`${basePath}/${fileName}`, 'utf8').trim();
      return value || undefined;
    } catch {
      return undefined;
    }
  };

  return {
    serviceAccount: process.env['K8S_SERVICE_ACCOUNT_NAME'],
    namespace: process.env['K8S_SERVICE_ACCOUNT_NAMESPACE'] || read('namespace'),
    iamRole: process.env['K8S_IAM_ROLE_NAME'] || undefined,
  };
}

function sendKubernetesError(res: Response, error: KubernetesError, kubernetesHost?: string): Response {
  if (error.reason === 'access_denied') {
    return res.status(403).json({
      error: error.message,
      reason: error.reason,
      identity: readServiceAccountIdentity(),
      kubernetesHost,
      diagnostics: error.diagnostics,
    });
  }
  return res.status(error.statusCode).json({ error: error.message, reason: error.reason, kubernetesHost, diagnostics: error.diagnostics });
}

/**
 * VSO resource lookups go through VaultLens's own Kubernetes service-account
 * credentials, not the caller's Vault token — Kubernetes has no concept of the
 * caller's Vault ACLs to defer to. So instead of a blanket admin requirement,
 * gate access on whether the caller's own token can already read this specific
 * auth mount's config in Vault — the same bar as managing that mount at all.
 */
async function canReadAuthMountConfig(token: string, method: string): Promise<boolean> {
  try {
    const path = `auth/${method}/config`;
    const resp = await vaultClient.post<Record<string, unknown>>(
      '/sys/capabilities-self',
      token,
      { paths: [path] },
    );
    const caps = (resp as { capabilities?: string[] }).capabilities ?? resp[path];
    const capList = Array.isArray(caps) ? caps as string[] : [];
    return capList.includes('root') || capList.includes('read');
  } catch {
    return false;
  }
}

router.use(authMiddleware);

interface AuthMountsResponse {
  data: Record<string, {
    type: string;
    description: string;
    accessor: string;
    config: Record<string, unknown>;
  }>;
}

function getRoleListPath(authType: string, mountPath: string): string {
  const normalizedMount = mountPath.replace(/\/$/, '');

  // Most auth methods use /role for listing roles
  switch (authType) {
    case 'approle':
    case 'kubernetes':
    case 'oidc':
    case 'jwt':
    case 'aws':
    case 'azure':
    case 'gcp':
    case 'ldap':
    case 'cert':
    case 'token':
      return `/auth/${normalizedMount}/role`;
    default:
      return `/auth/${normalizedMount}/role`;
  }
}

// List auth methods
router.get(
  '/',
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const response = await vaultClient.get<AuthMountsResponse>(
        '/sys/auth',
        req.vaultToken!
      );

      const methods = Object.entries(response.data).map(([path, info]) => ({
        path,
        type: info.type,
        description: info.description,
        accessor: info.accessor,
        config: info.config,
      }));

      updateVsoTargets(methods);
      authMethodOperationsTotal.inc({ operation: 'list' });
      res.json({ authMethods: methods });
    } catch (error) {
      next(error);
    }
  }
);

// VSO up/down according to Prometheus
router.get(
  '/:method/vso-status',
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const method = String(req.params['method']).replace(/\/$/, '');
      if (!(await canReadAuthMountConfig(req.vaultToken!, method))) {
        res.status(403).json({ error: 'You do not have read access to this auth mount' });
        return;
      }
      res.json(await getVsoStatus(method));
    } catch (error) {
      next(error);
    }
  }
);

// List VSO resources for a Kubernetes auth mount. The downstream request is
// deliberately deferred until this tab is opened by the client.
router.get(
  '/:method/vso-resources',
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    let kubernetesHost: string | undefined;
    try {
      const featureConfig = await readAuthMethodsConfig();
      if (!featureConfig.enableVsoResources) return res.status(404).json({ error: 'Not found' });

      const method = String(req.params['method']).replace(/\/$/, '');
      if (!(await canReadAuthMountConfig(req.vaultToken!, method))) {
        return res.status(403).json({ error: 'You do not have read access to this auth mount' });
      }
      const authConfig = await vaultClient.get<{ data: Record<string, unknown> }>(
        `/auth/${encodeURIComponent(method)}/config`,
        req.vaultToken!,
      );
      const authType = await getAuthTypeForMount(method, req.vaultToken!);
      if (authType !== 'kubernetes') return res.status(404).json({ error: 'Not found' });
      kubernetesHost = authConfig.data?.['kubernetes_host'] as string | undefined;
      if (!kubernetesHost) {
        throw new KubernetesError('Kubernetes endpoint is not configured', 503);
      }
      const kubernetesCaCert = authConfig.data?.['kubernetes_ca_cert'] as string | undefined;

      const roleFilter = typeof req.query['role'] === 'string' && req.query['role'] ? req.query['role'] : undefined;

      // Best-effort — if listing roles fails (permissions, etc.) we simply skip
      // the "this VaultAuth's role no longer exists in Vault" check below.
      let vaultRoleNames: string[] | undefined;
      try {
        const roleList = await vaultClient.list<{ data: { keys: string[] } }>(
          getRoleListPath(authType, method),
          req.vaultToken!,
        );
        vaultRoleNames = roleList.data.keys;
      } catch {
        vaultRoleNames = undefined;
      }

      const resources = await listVsoResources(method, kubernetesHost, { role: roleFilter, vaultRoleNames }, kubernetesCaCert);
      return res.json({ resources, supportedKinds: VSO_RESOURCES.map(({ kind, resource }) => ({ kind, resource })) });
    } catch (error) {
      if (error instanceof KubernetesError) return sendKubernetesError(res, error, kubernetesHost);
      return next(error);
    }
  },
);

// List and tail Vault Secrets Operator pod logs for a Kubernetes auth mount's cluster.
router.get(
  '/:method/vso-logs',
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    let kubernetesHost: string | undefined;
    try {
      const featureConfig = await readAuthMethodsConfig();
      if (!featureConfig.enableVsoLogs) return res.status(404).json({ error: 'Not found' });

      const method = String(req.params['method']).replace(/\/$/, '');
      if (!(await canReadAuthMountConfig(req.vaultToken!, method))) {
        return res.status(403).json({ error: 'You do not have read access to this auth mount' });
      }
      const authConfig = await vaultClient.get<{ data: Record<string, unknown> }>(
        `/auth/${encodeURIComponent(method)}/config`,
        req.vaultToken!,
      );
      const authType = await getAuthTypeForMount(method, req.vaultToken!);
      if (authType !== 'kubernetes') return res.status(404).json({ error: 'Not found' });
      kubernetesHost = authConfig.data?.['kubernetes_host'] as string | undefined;
      if (!kubernetesHost) {
        throw new KubernetesError('Kubernetes endpoint is not configured', 503);
      }
      const kubernetesCaCert = authConfig.data?.['kubernetes_ca_cert'] as string | undefined;

      const pods = await listOperatorPods(method, kubernetesHost, undefined, kubernetesCaCert);
      if (pods.length === 0) {
        return res.json({ pods: [], selectedPod: null, lines: [] });
      }

      const requestedPod = typeof req.query['pod'] === 'string' ? req.query['pod'] : undefined;
      const selected = pods.find((p) => p.name === requestedPod) ?? pods[0];
      const parsedTailLines = Number.parseInt(String(req.query['tailLines'] ?? '500'), 10);
      const tailLines = Number.isFinite(parsedTailLines) ? parsedTailLines : 500;

      const text = await getPodLogs(method, kubernetesHost, selected.namespace, selected.name, {
        container: 'manager',
        tailLines,
      }, kubernetesCaCert);

      return res.json({ pods, selectedPod: selected.name, lines: text.split('\n') });
    } catch (error) {
      if (error instanceof KubernetesError) return sendKubernetesError(res, error, kubernetesHost);
      return next(error);
    }
  },
);

// Fetch one allowlisted VSO object as YAML.
router.get(
  '/:method/vso-resources/:kind/:resource/:namespace/:name',
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    let kubernetesHost: string | undefined;
    try {
      const featureConfig = await readAuthMethodsConfig();
      if (!featureConfig.enableVsoResources) return res.status(404).json({ error: 'Not found' });

      const method = String(req.params['method']).replace(/\/$/, '');
      if (!(await canReadAuthMountConfig(req.vaultToken!, method))) {
        return res.status(403).json({ error: 'You do not have read access to this auth mount' });
      }
      const kind = String(req.params['kind']);
      const resource = String(req.params['resource']);
      const namespaceValue = String(req.params['namespace']);
      const name = String(req.params['name']);
      const namespace = namespaceValue === '_' ? undefined : namespaceValue;
      const authConfig = await vaultClient.get<{ data: Record<string, unknown> }>(
        `/auth/${encodeURIComponent(method)}/config`,
        req.vaultToken!,
      );
      const authType = await getAuthTypeForMount(method, req.vaultToken!);
      if (authType !== 'kubernetes') return res.status(404).json({ error: 'Not found' });
      kubernetesHost = authConfig.data?.['kubernetes_host'] as string | undefined;
      if (!kubernetesHost) {
        throw new KubernetesError('Kubernetes endpoint is not configured', 503);
      }
      const kubernetesCaCert = authConfig.data?.['kubernetes_ca_cert'] as string | undefined;

      const result = await getVsoResource(method, kubernetesHost, kind, resource, namespace, name, kubernetesCaCert);
      return res.json(result);
    } catch (error) {
      if (error instanceof KubernetesError) return sendKubernetesError(res, error, kubernetesHost);
      return next(error);
    }
  },
);

// List roles for a given auth method
router.get(
  '/:method/roles',
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const method = String(req.params['method']);

      // First get the auth method type
      const authResponse = await vaultClient.get<AuthMountsResponse>(
        '/sys/auth',
        req.vaultToken!
      );

      const methodKey = `${method}/`;
      const authInfo = authResponse.data[methodKey];
      const authType = authInfo?.type || method;

      const rolePath = getRoleListPath(authType, method);

      try {
        const response = await vaultClient.list<{
          data: { keys: string[] };
        }>(rolePath, req.vaultToken!);

        authMethodOperationsTotal.inc({ operation: 'roles_list' });
        res.json({
          method,
          type: authType,
          roles: response.data.keys,
        });
      } catch (innerError) {
        // Vault returns 404 when no roles exist or the auth method doesn't support role listing
        if (innerError instanceof VaultError && innerError.statusCode === 404) {
          res.json({ method, type: authType, roles: [] });
          return;
        }
        throw innerError;
      }
    } catch (error) {
      next(error);
    }
  }
);

// Get a specific role's details
router.get(
  '/:method/roles/:role',
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const method = String(req.params['method']);
      const role = String(req.params['role']);
      const normalizedMount = method.replace(/\/$/, '');

      const [response, authType] = await Promise.all([
        vaultClient.get<{ data: Record<string, unknown> }>(
          `/auth/${normalizedMount}/role/${encodeURIComponent(role)}`,
          req.vaultToken!
        ),
        getAuthTypeForMount(normalizedMount, req.vaultToken!),
      ]);

      const data = { ...response.data };
      if (authType === 'approle') {
        // role-id is a separate endpoint; it is an identifier, not a secret. Best-effort so a missing read grant doesn't hide the role.
        try {
          const rid = await vaultClient.get<{ data: { role_id: string } }>(
            `/auth/${normalizedMount}/role/${encodeURIComponent(role)}/role-id`,
            req.vaultToken!
          );
          data['role_id'] = rid.data.role_id;
        } catch { /* leave role_id absent */ }
      }

      res.json({
        method,
        role,
        authType,
        data,
      });
    } catch (error) {
      next(error);
    }
  }
);

// ── Auth method config (type-specific, e.g. /auth/oidc/config) ──────────────
router.get(
  '/:method/config',
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const mount = String(req.params['method']).replace(/\/$/, '');
      const response = await vaultClient.get<{ data: Record<string, unknown> }>(
        `/auth/${encodeURIComponent(mount)}/config`,
        req.vaultToken!
      );
      return res.json({ config: response.data ?? {} });
    } catch (error) {
      // Vault returns 404 when config hasn't been set up yet — treat as empty config
      if (error instanceof VaultError && error.statusCode === 404) {
        return res.json({ config: {} });
      }
      return next(error);
    }
  }
);

router.post(
  '/:method/config',
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const mount = String(req.params['method']).replace(/\/$/, '');
      const body = req.body as Record<string, unknown>;
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return res.status(400).json({ error: 'Request body must be a JSON object' });
      }
      if (Object.keys(body).length > 50) {
        return res.status(400).json({ error: 'Too many configuration keys' });
      }
      await vaultClient.post(
        `/auth/${encodeURIComponent(mount)}/config`,
        req.vaultToken!,
        body
      );
      authMethodOperationsTotal.inc({ operation: 'configure' });
      return res.json({ success: true });
    } catch (error) {
      // Vault 400s on this endpoint are always configuration mistakes (bad
      // kubernetes_host URL, malformed PEM, etc.), never security-sensitive —
      // surface the real reason instead of the generic "Vault request failed".
      if (error instanceof VaultError && error.statusCode === 400) {
        return res.status(400).json({ error: error.message || 'Invalid configuration' });
      }
      return next(error);
    }
  }
);

// ── Method options (sys/auth/:mount/tune) ────────────────────────────────────
router.get(
  '/:method/tune',
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const mount = String(req.params['method']).replace(/\/$/, '');
      // /sys/auth/:mount/tune returns data at the root level (no .data wrapper)
      try {
        const response = await vaultClient.get<Record<string, unknown>>(
          `/sys/auth/${encodeURIComponent(mount)}/tune`,
          req.vaultToken!
        );
        return res.json({ tune: response });
      } catch (tuneError) {
        // /sys/auth/:mount/tune is a sudo-protected path. Fall back to the
        // /sys/auth listing which includes the same config fields and is
        // accessible with a standard read permission.
        if (tuneError instanceof VaultError && tuneError.statusCode === 403) {
          const authResponse = await vaultClient.get<AuthMountsResponse>(
            '/sys/auth',
            req.vaultToken!
          );
          const mountKey = `${mount}/`;
          const mountInfo = authResponse.data[mountKey];
          if (mountInfo) {
            const tune = {
              description: mountInfo.description ?? '',
              ...mountInfo.config,
            };
            return res.json({ tune, readonly: true });
          }
          return res.json({ tune: {}, readonly: true });
        }
        throw tuneError;
      }
    } catch (error) {
      return next(error);
    }
  }
);

router.post(
  '/:method/tune',
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const mount = String(req.params['method']).replace(/\/$/, '');
      const body = req.body as Record<string, unknown>;
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return res.status(400).json({ error: 'Request body must be a JSON object' });
      }
      if (Object.keys(body).length > 50) {
        return res.status(400).json({ error: 'Too many tune parameters' });
      }
      await vaultClient.post(
        `/sys/auth/${encodeURIComponent(mount)}/tune`,
        req.vaultToken!,
        body
      );
      return res.json({ success: true });
    } catch (error) {
      return next(error);
    }
  }
);

// ── Role CRUD ─────────────────────────────────────────────────────────────────

// Create or update a role
router.post(
  '/:method/roles/:role',
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const mount = String(req.params['method']).replace(/\/$/, '');
      const role = String(req.params['role']);
      if (!role || !/^[\w-]+$/.test(role)) {
        return res.status(400).json({ error: 'Invalid role name' });
      }
      const body = req.body as Record<string, unknown>;
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return res.status(400).json({ error: 'Request body must be a JSON object' });
      }
      if (Object.keys(body).length > 100) {
        return res.status(400).json({ error: 'Too many role parameters' });
      }
      await vaultClient.post(
        `/auth/${encodeURIComponent(mount)}/role/${encodeURIComponent(role)}`,
        req.vaultToken!,
        body
      );
      return res.json({ success: true, method: mount, role });
    } catch (error) {
      return next(error);
    }
  }
);

// Delete a role
router.delete(
  '/:method/roles/:role',
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const mount = String(req.params['method']).replace(/\/$/, '');
      const role = String(req.params['role']);
      if (!role || !/^[\w-]+$/.test(role)) {
        return res.status(400).json({ error: 'Invalid role name' });
      }
      await vaultClient.delete(
        `/auth/${encodeURIComponent(mount)}/role/${encodeURIComponent(role)}`,
        req.vaultToken!
      );
      return res.json({ success: true });
    } catch (error) {
      return next(error);
    }
  }
);

// ── AppRole Secret ID Management ─────────────────────────────────────────────

// Generate a new secret ID for an AppRole role (returned one time only)
router.post(
  '/:method/roles/:role/secret-id',
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const mount = String(req.params['method']).replace(/\/$/, '');
      const role = String(req.params['role']);
      if (!role || !/^[\w-]+$/.test(role)) {
        return res.status(400).json({ error: 'Invalid role name' });
      }
      const response = await vaultClient.post<{
        data: { secret_id: string; secret_id_accessor: string; secret_id_ttl: number; secret_id_num_uses: number };
      }>(
        `/auth/${encodeURIComponent(mount)}/role/${encodeURIComponent(role)}/secret-id`,
        req.vaultToken!,
        {}
      );
      return res.json({
        secretId: response.data.secret_id,
        accessor: response.data.secret_id_accessor,
        ttl: response.data.secret_id_ttl,
        numUses: response.data.secret_id_num_uses,
      });
    } catch (error) {
      return next(error);
    }
  }
);

// List secret ID accessors with metadata for an AppRole role.
// Actual secret ID values are never exposed — only accessor IDs and their metadata.
router.get(
  '/:method/roles/:role/secret-ids',
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const mount = String(req.params['method']).replace(/\/$/, '');
      const role = String(req.params['role']);
      if (!role || !/^[\w-]+$/.test(role)) {
        return res.status(400).json({ error: 'Invalid role name' });
      }

      let keys: string[] = [];
      try {
        const response = await vaultClient.list<{ data: { keys: string[] } }>(
          `/auth/${encodeURIComponent(mount)}/role/${encodeURIComponent(role)}/secret-id`,
          req.vaultToken!
        );
        keys = response.data.keys ?? [];
      } catch (innerError) {
        if (innerError instanceof VaultError && innerError.statusCode === 404) {
          return res.json({ secretIds: [] });
        }
        throw innerError;
      }

      // Look up metadata for each accessor in parallel (best-effort — failures return partial data)
      const secretIds = await Promise.all(
        keys.map(async (accessor) => {
          try {
            const lookup = await vaultClient.post<{
              data: {
                secret_id_accessor: string;
                creation_time: string;
                expiration_time: string;
                last_updated_time: string;
                secret_id_num_uses: number;
                secret_id_ttl: number;
                cidr_list: string[];
                metadata: Record<string, string>;
              };
            }>(
              `/auth/${encodeURIComponent(mount)}/role/${encodeURIComponent(role)}/secret-id-accessor/lookup`,
              req.vaultToken!,
              { secret_id_accessor: accessor }
            );
            const d = lookup.data;
            const zeroTime = '0001-01-01T00:00:00Z';
            return {
              accessor,
              creationTime: d.creation_time || null,
              expirationTime: d.expiration_time && d.expiration_time !== zeroTime ? d.expiration_time : null,
              lastUpdatedTime: d.last_updated_time || null,
              numUses: d.secret_id_num_uses ?? 0,
              ttl: d.secret_id_ttl ?? 0,
              cidrList: d.cidr_list ?? [],
            };
          } catch {
            // Lookup may fail with 403/404 — still return the accessor with no metadata
            return { accessor, creationTime: null, expirationTime: null, lastUpdatedTime: null, numUses: 0, ttl: 0, cidrList: [] };
          }
        })
      );

      return res.json({ secretIds });
    } catch (error) {
      return next(error);
    }
  }
);

// Destroy a secret ID by accessor
router.delete(
  '/:method/roles/:role/secret-ids/:accessor',
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const mount = String(req.params['method']).replace(/\/$/, '');
      const role = String(req.params['role']);
      const accessor = String(req.params['accessor']);
      if (!role || !/^[\w-]+$/.test(role)) {
        return res.status(400).json({ error: 'Invalid role name' });
      }
      if (!accessor || !/^[0-9a-fA-F-]{5,100}$/.test(accessor)) {
        return res.status(400).json({ error: 'Invalid accessor format' });
      }
      await vaultClient.post(
        `/auth/${encodeURIComponent(mount)}/role/${encodeURIComponent(role)}/secret-id-accessor/destroy`,
        req.vaultToken!,
        { secret_id_accessor: accessor }
      );
      return res.json({ success: true });
    } catch (error) {
      return next(error);
    }
  }
);

// ── Developer Integration Template ───────────────────────────────────────────

// Helper: resolve auth type for a given mount
async function getAuthTypeForMount(mount: string, token: string): Promise<string> {
  try {
    const authResponse = await vaultClient.get<AuthMountsResponse>('/sys/auth', token);
    const methodKey = `${mount.replace(/\/$/, '')}/`;
    return authResponse.data[methodKey]?.type ?? mount;
  } catch {
    return mount;
  }
}

// Helper: build substitution variables from Vault config + role data
function buildTemplateVars(
  mount: string,
  role: string,
  authType: string,
  roleData: Record<string, unknown>,
): Record<string, string> {
  const arr = (v: unknown): string =>
    Array.isArray(v) ? (v as string[]).join(', ') : String(v ?? '—');
  const first = (v: unknown): string =>
    Array.isArray(v) && v.length > 0 ? String(v[0]) : String(v ?? '<value>');

  return {
    VAULT_ADDR: config.vaultAddr,
    MOUNT_PATH: mount.replace(/\/$/, ''),
    ROLE_NAME: role,
    AUTH_TYPE: authType,
    // Common
    TOKEN_POLICIES: arr(roleData['token_policies'] ?? roleData['policies']),
    // Kubernetes
    SA_NAMES: arr(roleData['bound_service_account_names']),
    SA_NAMESPACES: arr(roleData['bound_service_account_namespaces']),
    SA_NAME_0: first(roleData['bound_service_account_names']),
    SA_NAMESPACE_0: first(roleData['bound_service_account_namespaces']),
    // AWS
    BOUND_IAM_ROLE_ARNS: arr(roleData['bound_iam_role_arns'] ?? roleData['bound_iam_principal_arns']),
    // Azure
    BOUND_SUBSCRIPTION_IDS: arr(roleData['bound_subscription_ids']),
    BOUND_RESOURCE_GROUPS: arr(roleData['bound_resource_groups']),
    // GCP
    BOUND_SERVICE_ACCOUNTS: arr(roleData['bound_service_accounts']),
    BOUND_PROJECTS: arr(roleData['bound_projects']),
    // JWT / OIDC
    BOUND_AUDIENCES: arr(roleData['bound_audiences']),
    ALLOWED_REDIRECT_URIS: arr(roleData['allowed_redirect_uris']),
  };
}

/**
 * GET /api/auth-methods/:method/developer-template?role=<name>
 * Returns the developer integration guide for the given auth mount+role.
 */
router.get(
  '/:method/developer-template',
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const mount = String(req.params['method']).replace(/\/$/, '');
      const role = String(req.query['role'] ?? '');

      if (!mount || !/^[\w-]+$/.test(mount)) {
        return res.status(400).json({ error: 'Invalid mount name' });
      }
      if (role && !/^[\w-]+$/.test(role)) {
        return res.status(400).json({ error: 'Invalid role name' });
      }

      const authType = await getAuthTypeForMount(mount, req.vaultToken!);
      const authTypeKey = authType.toLowerCase();

      // Fetch role data for template substitution (ignore errors — role may not exist yet)
      let roleData: Record<string, unknown> = {};
      if (role) {
        try {
          const roleResp = await vaultClient.get<{ data: Record<string, unknown> }>(
            `/auth/${encodeURIComponent(mount)}/role/${encodeURIComponent(role)}`,
            req.vaultToken!,
          );
          roleData = roleResp.data ?? {};
        } catch {
          // ignore — use empty role data, placeholders stay as-is
        }
      }

      // Get template from disk cache (disk file = admin has customized it)
      const fileTemplate = getTemplate(authTypeKey);
      // isCustomized = true only when an admin has saved a custom override on disk
      const isCustomized = fileTemplate !== undefined;
      // Fall back to built-in default template if no disk override exists
      const rawTemplate = fileTemplate ?? defaultTemplates[authTypeKey] ?? '';

      // Admin capability check (re-use same logic as requireAdmin without middleware)
      const policies = req.tokenInfo?.policies ?? [];
      const canCustomize = policies.includes('root') || policies.includes('vaultlens-admin');

      const vars = buildTemplateVars(mount, role, authType, roleData);
      const content = substituteTemplate(rawTemplate, vars);

      const authMethodsCfg = await readAuthMethodsConfig();

      return res.json({ content, rawTemplate, authType, isCustomized, canCustomize, templateVars: vars, enabled: authMethodsCfg.enableDevIntegrationGuides });
    } catch (error) {
      return next(error);
    }
  },
);

/**
 * PUT /api/auth-methods/:method/developer-template
 * Admin-only: override the template for this auth type.
 * Body: { content: string }
 */
router.put(
  '/:method/developer-template',
  requireAdmin,
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const mount = String(req.params['method']).replace(/\/$/, '');
      if (!mount || !/^[\w-]+$/.test(mount)) {
        return res.status(400).json({ error: 'Invalid mount name' });
      }

      const body = req.body as { content?: unknown };
      if (typeof body?.content !== 'string' || body.content.trim().length === 0) {
        return res.status(400).json({ error: 'content must be a non-empty string' });
      }
      if (body.content.length > 50_000) {
        return res.status(400).json({ error: 'Template content too large (max 50 KB)' });
      }

      const authType = await getAuthTypeForMount(mount, req.vaultToken!);
      const authTypeKey = authType.toLowerCase();

      // Save override to disk
      await saveTemplateToDisk(authTypeKey, body.content);

      return res.json({ success: true, authType });
    } catch (error) {
      return next(error);
    }
  },
);

/**
 * DELETE /api/auth-methods/:method/developer-template
 * Admin-only: reset the template for this auth type to the built-in default.
 */
router.delete(
  '/:method/developer-template',
  requireAdmin,
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const mount = String(req.params['method']).replace(/\/$/, '');
      if (!mount || !/^[\w-]+$/.test(mount)) {
        return res.status(400).json({ error: 'Invalid mount name' });
      }

      const authType = await getAuthTypeForMount(mount, req.vaultToken!);
      const authTypeKey = authType.toLowerCase();

      // Delete disk override so built-in default is restored
      await deleteTemplateOverride(authTypeKey);

      return res.json({ success: true, authType });
    } catch (error) {
      return next(error);
    }
  },
);

export default router;
