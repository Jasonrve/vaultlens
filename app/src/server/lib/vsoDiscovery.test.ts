import test from 'node:test';
import assert from 'node:assert/strict';
import { parseVsoUrl, updateVsoTargets, getHttpSd, getVsoStatus } from './vsoDiscovery.js';

test('parseVsoUrl variants', () => {
  assert.equal(parseVsoUrl('hi\nvso: http://a:8080/metrics'), 'http://a:8080/metrics');
  assert.equal(parseVsoUrl('vso-url=https://b/m'), 'https://b/m');
  assert.equal(parseVsoUrl('nothing here'), undefined);
});

test('parseVsoUrl defaults scheme to http and path to /metrics', () => {
  assert.equal(parseVsoUrl('vso: vso-metrics:8080'), 'http://vso-metrics:8080/metrics');
  assert.equal(parseVsoUrl('vso: https://host:8443'), 'https://host:8443/metrics');
  assert.equal(parseVsoUrl('vso: host.example.com/custom'), 'http://host.example.com/custom');
  assert.equal(parseVsoUrl('vso: production'), undefined);
});

test('http sd output only for kubernetes mounts with label', () => {
  updateVsoTargets([
    { path: 'k8s/', type: 'kubernetes', description: 'vso: https://vso:8443/metrics' },
    { path: 'jwt/', type: 'jwt', description: 'vso: http://x/metrics' },
    { path: 'k8s2/', type: 'kubernetes', description: 'plain' },
  ]);
  assert.deepEqual(getHttpSd(), [{
    targets: ['vso:8443'],
    labels: { job: 'vso', auth_method: 'k8s', __scheme__: 'https', __metrics_path__: '/metrics' },
  }]);
});

test('status mapping', async () => {
  const mk = (value: string | null) => (async () => ({
    json: async () => ({ data: { result: value === null ? [] : [{ value: [0, value] }] } }),
  })) as unknown as typeof fetch;
  assert.equal((await getVsoStatus('k8s', mk('1'), 'http://p')).up, true);
  assert.equal((await getVsoStatus('k8s', mk('0'), 'http://p')).up, false);
  assert.equal((await getVsoStatus('k8s', mk(null), 'http://p')).up, null);
  assert.equal((await getVsoStatus('k8s', mk('1'), '')).configured, false);
});
