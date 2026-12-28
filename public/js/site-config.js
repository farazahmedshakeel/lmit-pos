// Runtime site configuration shared by the web, Windows and Android targets.
// The same /config.json file is loaded by every target and applied at runtime:
// colours become CSS variables on <html>, brand name updates the title and the
// app name, and optional menu.hidden removes sidebar entries.
export const siteConfig = {
  brand: { name: '', nameAr: '' },
  theme: {},
  menu: { hidden: [] },
};

function isSafeColor(value) {
  return typeof value === 'string' && /^#[0-9a-fA-F]{3,8}$|^rgb(a)?\([\d\s.,%]+\)$|^hsl(a)?\([\d\s.,%deg]+\)$|^[a-zA-Z]+$/.test(value.trim());
}

export function applySiteConfig(cfg) {
  if (!cfg || typeof cfg !== 'object') return siteConfig;
  if (cfg.brand && typeof cfg.brand === 'object') {
    if (typeof cfg.brand.name === 'string') siteConfig.brand.name = cfg.brand.name.trim().slice(0, 80);
    if (typeof cfg.brand.nameAr === 'string') siteConfig.brand.nameAr = cfg.brand.nameAr.trim().slice(0, 80);
  }
  if (cfg.menu && typeof cfg.menu === 'object' && Array.isArray(cfg.menu.hidden)) {
    siteConfig.menu.hidden = cfg.menu.hidden.map((x) => String(x)).filter(Boolean);
  }
  if (cfg.theme && typeof cfg.theme === 'object' && typeof document !== 'undefined') {
    const root = document.documentElement;
    for (const [key, value] of Object.entries(cfg.theme)) {
      if (!/^--[a-z0-9-]+$/i.test(key) || !isSafeColor(value)) continue;
      root.style.setProperty(key, value.trim());
      siteConfig.theme[key] = value.trim();
    }
  }
  if (typeof document !== 'undefined') {
    const name = siteConfig.brand.name;
    if (name) {
      document.title = name;
      const meta = document.querySelector('meta[name="application-name"]');
      if (meta) meta.setAttribute('content', name);
    }
    if (siteConfig.brand.nameAr) {
      document.documentElement.dataset.brandAr = siteConfig.brand.nameAr;
    }
  }
  return siteConfig;
}

export const configReady = (typeof fetch === 'function'
  ? fetch('/config.json', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((cfg) => applySiteConfig(cfg))
      .catch(() => siteConfig)
  : Promise.resolve(siteConfig));
