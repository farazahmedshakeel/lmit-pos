-- Cloud product catalogue (D1) and device registry for SnS PoS.
-- The Durable Object SQLite database stays the transactional store for sales,
-- stock and purchasing. This database keeps a versioned copy of each product
-- so devices can sync the catalogue without reading the Durable Object.

CREATE TABLE IF NOT EXISTS catalog_state (
  tenant_slug TEXT PRIMARY KEY,
  version INTEGER NOT NULL DEFAULT 0,
  product_count INTEGER NOT NULL DEFAULT 0,
  migrated_at INTEGER
);

CREATE TABLE IF NOT EXISTS catalog_products (
  tenant_slug TEXT NOT NULL,
  product_id INTEGER NOT NULL,
  data TEXT NOT NULL,
  version INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_slug, product_id)
);

CREATE INDEX IF NOT EXISTS idx_catalog_products_version
  ON catalog_products(tenant_slug, version);

CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  tenant_slug TEXT NOT NULL,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER,
  last_sync_version INTEGER NOT NULL DEFAULT 0,
  revoked_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_devices_tenant
  ON devices(tenant_slug, created_at);
