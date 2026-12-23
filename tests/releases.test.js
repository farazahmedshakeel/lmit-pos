import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickAsset, installerFor, fileSize, RELEASES_API, RELEASES_PAGE } from '../public/js/releases.js';

const release = {
  tag_name: 'v1.2.0',
  published_at: '2026-12-20T10:00:00Z',
  assets: [
    { name: 'SnS-PoS-Setup-Admin.exe', size: 52_000_000, browser_download_url: 'https://github.com/farazahmedshakeel/lmit-pos/releases/download/v1.2.0/SnS-PoS-Setup-Admin.exe' },
    { name: 'SnS-PoS-Setup-User.exe', size: 64_000_000, browser_download_url: 'https://github.com/farazahmedshakeel/lmit-pos/releases/download/v1.2.0/SnS-PoS-Setup-User.exe' },
  ],
};

test('picks separate user and admin installer assets from GitHub release', () => {
  const user = pickAsset(release, 'user');
  const admin = pickAsset(release, 'admin');
  assert.match(user.url, /SnS-PoS-Setup-User\.exe$/);
  assert.match(admin.url, /SnS-PoS-Setup-Admin\.exe$/);
  assert.equal(user.version, 'v1.2.0');
  assert.equal(pickAsset({ assets: [] }, 'user'), null);
});

test('fetches installer without credentials and falls back to releases page', async () => {
  let calledUrl = '';
  let sawAuth = false;
  const fetchOk = async (url, opts) => {
    calledUrl = url;
    sawAuth = !!(opts?.headers?.authorization || opts?.headers?.Authorization);
    return { ok: true, json: async () => release };
  };
  const direct = await installerFor('admin', fetchOk);
  assert.equal(calledUrl, RELEASES_API);
  assert.equal(sawAuth, false);
  assert.equal(direct.direct, true);
  assert.match(direct.url, /SnS-PoS-Setup-Admin\.exe$/);

  const fetchFail = async () => { throw new Error('offline'); };
  const fallback = await installerFor('user', fetchFail);
  assert.equal(fallback.direct, false);
  assert.equal(fallback.url, `${RELEASES_PAGE}/latest`);

  const fetch404 = async () => ({ ok: false, status: 404, json: async () => ({}) });
  const empty = await installerFor('user', fetch404);
  assert.equal(empty.direct, false);
  assert.equal(empty.url, `${RELEASES_PAGE}/latest`);
});

test('file size label', () => {
  assert.equal(fileSize(64_000_000), '61.0 MB');
  assert.equal(fileSize(0), '');
  assert.equal(fileSize(2048), '2 KB');
});
