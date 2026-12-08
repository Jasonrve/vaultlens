# -- Build stage --------------------------------------------
FROM node:22-alpine AS builder

WORKDIR /build

# Copy entire application source
COPY app/ ./

# Install dependencies (node:22-alpine ships with a working npm — do NOT upgrade globally)
RUN npm ci

# Build application
RUN npm run build

# -- Production stage --------------------------------------
FROM node:22-alpine

RUN addgroup -g 1001 -S vaultlens && \
  adduser -S vaultlens -u 1001 -G vaultlens -s /sbin/nologin && \
    mkdir -p /app /backups && \
    chown vaultlens:vaultlens /app /backups

WORKDIR /app

# Copy package files with correct ownership so npm ci runs as vaultlens
COPY --chown=vaultlens:vaultlens --from=builder /build/package.json /build/package-lock.json ./

USER vaultlens

# Install production dependencies as vaultlens — no post-install chown needed
RUN npm ci --omit=dev && npm cache clean --force

# Copy built application
COPY --chown=vaultlens:vaultlens --from=builder /build/dist ./dist

COPY --chmod=755 docker-entrypoint.sh /usr/local/bin/vaultlens-entrypoint

# Create runtime data directories
RUN mkdir -p /app/data/logos

ENV NODE_ENV=production
ENV PORT=3001
ENV VAULTLENS_BACKUP_PATH=/backups
ENV VAULTLENS_CONFIG_PATH=/data/config
ENV VAULTLENS_PKI_DB_PATH=/data/db/pki-certificates.sqlite
ENV VAULTLENS_AUDIT_DB=/data/db/security-audit.sqlite
ENV VAULTLENS_CLIENT_INTEL_DB=/data/db/client-intelligence.sqlite

EXPOSE 3001

ENTRYPOINT ["/usr/local/bin/vaultlens-entrypoint"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://localhost:3001/api/health || exit 1

CMD ["node", "dist/server/server.js"]
