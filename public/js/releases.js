// Installer distribution from GitHub Releases.
// Installer files are stored only on GitHub Releases, not in Cloudflare storage.
// Both the customer installer and the admin installer are public release assets,
// so nobody needs GitHub credentials or an account to download them.

export const GITHUB_REPO = 'farazahmedshakeel/lmit-pos';
export const RELEASES_PAGE = `https://github.com/${GITHUB_REPO}/releases`;
export const RELEASES_API = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;

export const INSTALLERS = {
  user: {
    key: 'user',
    asset: /^SnS[-\s]?PoS[-\s]?Setup[-\s]?User(?:[-\s].*)?\.exe$/i,
    page: `${RELEASES_PAGE}/latest`,
  },
  admin: {
    key: 'admin',
    asset: /^SnS[-\s]?PoS[-\s]?Setup[-\s]?Admin(?:[-\s].*)?\.exe$/i,
    page: `${RELEASES_PAGE}/latest`,
  },
};

export function pickAsset(release, kind) {
  const def = INSTALLERS[kind];
  if (!def || !release || !Array.isArray(release.assets)) return null;
  const found = release.assets.find((asset) => asset && def.asset.test(String(asset.name || '')));
  if (!found || !found.browser_download_url) return null;
  return {
    name: found.name,
    url: String(found.browser_download_url),
    size: Number(found.size || 0),
    version: String(release.tag_name || ''),
    publishedAt: release.published_at || '',
  };
}

// Returns the latest published installer for the edition. If GitHub is not
// reachable or the release is not published yet, it returns the releases page
// so the customer can still see available downloads.
export async function installerFor(kind, fetchImpl) {
  const doFetch = fetchImpl || ((url, opts) => fetch(url, opts));
  const def = INSTALLERS[kind] || INSTALLERS.user;
  try {
    const res = await doFetch(RELEASES_API, {
      headers: { accept: 'application/vnd.github+json' },
      cache: 'no-store',
    });
    if (res.ok) {
      const release = await res.json();
      const asset = pickAsset(release, kind);
      if (asset) return { ...asset, direct: true, page: RELEASES_PAGE };
    }
  } catch { /* fall through to the releases page */ }
  return { name: '', url: def.page, size: 0, version: '', publishedAt: '', direct: false, page: RELEASES_PAGE };
}

export function fileSize(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '';
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}
