import { defineConfig } from 'vitepress'

export default defineConfig({
  title: 'VaultLens',
  description: 'A Modern Web UI for HashiCorp Vault',
  base: '/vaultlens/',
  ignoreDeadLinks: [/^http:\/\/localhost/],

  head: [
    ['link', { rel: 'icon', type: 'image/png', href: '/vaultlens/logo.png' }],
  ],

  themeConfig: {
    logo: '/logo.png',
    siteTitle: 'VaultLens',

    nav: [
      {
        text: 'User Guide',
        items: [
          { text: 'Getting Started', link: '/guide/getting-started' },
          { text: 'Configuration', link: '/guide/configuration' },
          { text: 'Deployment', link: '/guide/deployment' },
        ]
      },
      { text: 'Features', link: '/features/secrets' },
      {
        text: 'Contributing',
        items: [
          { text: 'Overview', link: '/contributing/' },
          { text: 'Local Development', link: '/contributing/local-development' },
          { text: 'Architecture', link: '/architecture/overview' },
          { text: 'System Token', link: '/architecture/system-token' },
          { text: 'Security', link: '/architecture/security' },
            { text: 'Security Audit', link: '/architecture/security-audit' },
        ]
      },
      {
        text: 'Links',
        items: [
          { text: 'GitHub', link: 'https://github.com/Jasonrve/vaultlens' },
          { text: 'Docker Image', link: 'https://github.com/Jasonrve/vaultlens/pkgs/container/vaultlens' },
          { text: 'Releases', link: 'https://github.com/Jasonrve/vaultlens/releases' },
        ]
      }
    ],

    sidebar: {
      // User-facing sidebar — shown for /guide/ and /features/ paths
      '/guide/': [
        {
          text: 'User Guide',
          items: [
            { text: 'Getting Started', link: '/guide/getting-started' },
            { text: 'Configuration', link: '/guide/configuration' },
            { text: 'Deployment', link: '/guide/deployment' },
          ]
        },
        {
          text: 'Features',
          collapsed: false,
          items: [
            { text: 'Secret Management', link: '/features/secrets' },
            {
              text: 'Auth Methods',
              link: '/features/auth-methods',
              collapsed: true,
              items: [
                { text: 'Backend Auth Methods', link: '/features/auth-methods-index' },
                { text: 'Kubernetes', link: '/features/auth-methods-kubernetes' },
                { text: 'AppRole', link: '/features/auth-methods-approle' },
                { text: 'GitHub', link: '/features/auth-methods-github' },
                { text: 'OIDC and JWT', link: '/features/auth-methods-oidc-jwt' },
                { text: 'AWS', link: '/features/auth-methods-aws' },
                { text: 'GCP', link: '/features/auth-methods-gcp' },
                { text: 'Azure', link: '/features/auth-methods-azure' },
                { text: 'LDAP', link: '/features/auth-methods-ldap' },
                { text: 'UserPass', link: '/features/auth-methods-userpass' },
              ]
            },
            { text: 'ACL Policies', link: '/features/policies' },
            { text: 'Client Intelligence', link: '/features/client-intelligence' },
            { text: 'Security Audit', link: '/features/security-audit' },
            { text: 'Identity Management', link: '/features/identity' },
            { text: 'Visualizations', link: '/features/visualizations' },
            { text: 'PKI Certificates', link: '/features/pki-certificates' },
            { text: 'Permission Tester', link: '/features/permission-tester' },
            { text: 'Secret Sharing', link: '/features/sharing' },
            { text: 'Secret Generator', link: '/features/secret-generator' },
            { text: 'Secret Rotation', link: '/features/rotation' },
            { text: 'Backup & Restore', link: '/features/backup-restore' },
            { text: 'Webhooks', link: '/features/webhooks' },
            { text: 'Analytics', link: '/features/analytics' },
            { text: 'Branding', link: '/features/branding' },
          ]
        }
      ],

      '/features/': [
        {
          text: 'User Guide',
          collapsed: true,
          items: [
            { text: 'Getting Started', link: '/guide/getting-started' },
            { text: 'Configuration', link: '/guide/configuration' },
            { text: 'Deployment', link: '/guide/deployment' },
          ]
        },
        {
          text: 'Features',
          collapsed: false,
          items: [
            { text: 'Secret Management', link: '/features/secrets' },
            {
              text: 'Auth Methods',
              link: '/features/auth-methods',
              collapsed: true,
              items: [
                { text: 'Backend Auth Methods', link: '/features/auth-methods-index' },
                { text: 'Kubernetes', link: '/features/auth-methods-kubernetes' },
                { text: 'AppRole', link: '/features/auth-methods-approle' },
                { text: 'GitHub', link: '/features/auth-methods-github' },
                { text: 'OIDC and JWT', link: '/features/auth-methods-oidc-jwt' },
                { text: 'AWS', link: '/features/auth-methods-aws' },
                { text: 'GCP', link: '/features/auth-methods-gcp' },
                { text: 'Azure', link: '/features/auth-methods-azure' },
                { text: 'LDAP', link: '/features/auth-methods-ldap' },
                { text: 'UserPass', link: '/features/auth-methods-userpass' },
              ]
            },
            { text: 'ACL Policies', link: '/features/policies' },
            { text: 'Client Intelligence', link: '/features/client-intelligence' },
            { text: 'Security Audit', link: '/features/security-audit' },
            { text: 'Identity Management', link: '/features/identity' },
            { text: 'Visualizations', link: '/features/visualizations' },
            { text: 'PKI Certificates', link: '/features/pki-certificates' },
            { text: 'Permission Tester', link: '/features/permission-tester' },
            { text: 'Secret Sharing', link: '/features/sharing' },
            { text: 'Secret Generator', link: '/features/secret-generator' },
            { text: 'Secret Rotation', link: '/features/rotation' },
            { text: 'Backup & Restore', link: '/features/backup-restore' },
            { text: 'Webhooks', link: '/features/webhooks' },
            { text: 'Analytics', link: '/features/analytics' },
            { text: 'Branding', link: '/features/branding' },
          ]
        }
      ],

      // Developer/contributor sidebar — shown for /contributing/ and /architecture/ paths
      '/contributing/': [
        {
          text: 'Contributing',
          items: [
            { text: 'Overview', link: '/contributing/' },
            { text: 'Local Development', link: '/contributing/local-development' },
          ]
        },
        {
          text: 'Architecture',
          items: [
            { text: 'Overview', link: '/architecture/overview' },
            { text: 'System Token', link: '/architecture/system-token' },
            { text: 'Security', link: '/architecture/security' },
            { text: 'Security Audit', link: '/architecture/security-audit' },
          ]
        }
      ],

      '/architecture/': [
        {
          text: 'Contributing',
          items: [
            { text: 'Overview', link: '/contributing/' },
            { text: 'Local Development', link: '/contributing/local-development' },
          ]
        },
        {
          text: 'Architecture',
          items: [
            { text: 'Overview', link: '/architecture/overview' },
            { text: 'System Token', link: '/architecture/system-token' },
            { text: 'Security', link: '/architecture/security' },
            { text: 'Security Audit', link: '/architecture/security-audit' },
          ]
        }
      ]
    },

    socialLinks: [
      { icon: 'github', link: 'https://github.com/Jasonrve/vaultlens' }
    ],

    footer: {
      message: 'Released under the GPL-3.0 License.',
      copyright: 'Copyright © 2024–present Jason van Eeden'
    },

    editLink: {
      pattern: 'https://github.com/Jasonrve/vaultlens/edit/main/docs/:path',
      text: 'Edit this page on GitHub'
    },

    search: {
      provider: 'local'
    }
  }
})
