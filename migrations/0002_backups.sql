-- Free (D1) versioned catalogue backups. One row per snapshot, per business.
CREATE TABLE IF NOT EXISTS catalog_backups (
  tenant_slug TEXT NOT NULL,
  id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  product_version INTEGER NOT NULL,
  product_count INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (tenant_slug, id)
);
CREATE INDEX IF NOT EXISTS idx_catalog_backups_tenant_created
  ON catalog_backups(tenant_slug, created_at DESC);
