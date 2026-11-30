import dotenv from 'dotenv';

dotenv.config();

export const config = {
  port: parseInt(process.env['PORT'] || '3001', 10),
  vaultAddr: process.env['VAULT_ADDR'] || 'http://127.0.0.1:8200',
  vaultSystemToken: process.env['VAULT_SYSTEM_TOKEN'] || '',
  nodeEnv: process.env['NODE_ENV'] || 'development',
  corsOrigin: process.env['CORS_ORIGIN'] || '',
  vaultSkipTlsVerify: process.env['VAULT_SKIP_TLS_VERIFY'] === 'true',
  // Kubernetes auth — when set, replaces VAULT_SYSTEM_TOKEN
  vaultK8sAuthRole: process.env['VAULT_K8S_AUTH_ROLE'] || '',
  vaultK8sAuthMount: process.env['VAULT_K8S_AUTH_MOUNT'] || 'kubernetes',
  vaultK8sTokenPath: process.env['VAULT_K8S_TOKEN_PATH'] || '/var/run/secrets/kubernetes.io/serviceaccount/token',
  k8sSkipTlsVerify: process.env['K8S_SKIP_TLS_VERIFY'] === 'true',
  // Rate limiting
  rateLimitMax: parseInt(process.env['RATE_LIMIT_MAX'] || '500', 10),
  rateLimitWindowMs: parseInt(process.env['RATE_LIMIT_WINDOW_MS'] || String(15 * 60 * 1000), 10),
  sharingRateLimitMax: parseInt(process.env['SHARING_RATE_LIMIT_MAX'] || '20', 10),
  // Rate limit for the public /api/auth/methods endpoint (per minute)
  authMethodsRateLimitMax: parseInt(process.env['AUTH_METHODS_RATE_LIMIT_MAX'] || '30', 10),
  // Audit log — source: 'file' (default) or 'socket'
  auditLogPath: process.env['VAULT_AUDIT_LOG_PATH'] || '',
  auditSource: (process.env['VAULT_AUDIT_SOURCE'] || 'file') as 'file' | 'socket',
  // TCP socket server that receives Vault audit events in real-time
  auditSocketPort: parseInt(process.env['VAULT_AUDIT_SOCKET_PORT'] || '9090', 10),
  auditSocketHost: process.env['VAULT_AUDIT_SOCKET_HOST'] || '0.0.0.0',
  // Address from Vault's perspective used when auto-registering the socket audit device
  // On Docker Desktop (Windows/macOS): host.docker.internal:9090
  // On Linux Docker: 172.17.0.1:9090  (or set VAULT_AUDIT_SOCKET_VAULT_ADDRESS explicitly)
  auditSocketVaultAddress: process.env['VAULT_AUDIT_SOCKET_VAULT_ADDRESS'] || 'host.docker.internal:9090',
  configStoragePath: process.env['VAULTLENS_CONFIG_PATH'] || '',
  // Key used to encrypt sensitive values (e.g. the system AppRole secret_id) at rest in
  // config.ini. If unset, a random key is generated and persisted alongside config.ini —
  // see lib/configEncryption.ts. Set this explicitly when multiple instances must share
  // decryptable config (e.g. behind a load balancer) without relying on shared disk.
  configEncryptionKey: process.env['VAULTLENS_ENCRYPTION_KEY'] || '',
  // Optional Prometheus base URL; enables the VSO up/down indicator
  prometheusUrl: process.env['PROMETHEUS_URL'] || '',
  // Optional bearer token required by the public /vso-sd endpoint
  vsoSdToken: process.env['VSO_SD_TOKEN'] || '',
  // Backup storage directory
  backupStoragePath: process.env['VAULTLENS_BACKUP_PATH'] || '',
} as const;
