# Database operations guide

This guide explains where SnS PoS stores data, how writes are kept consistent, which
Cloudflare free-tier limits apply, how to watch them, and how to back up, restore and
deploy safely.

## 1. Data map

| Store | Binding | Contents | Writer |
| --- | --- | --- | --- |
| `Pos` Durable Object (one per store) | `env.POS` | SQLite database: products, stock levels and moves, sales, payments, sale items, returns, purchases, customers, suppliers, employees, sessions, settings, audit log, change requests, alerts, print jobs, low-stock index, FTS index | Only this object; requests for a store are serialized through it |
| `Platform` Durable Object | `env.PLATFORM` | Accounts, tenants, plans, backup switches | Platform routes only |
| D1 `sns-pos-catalog` | `env.CATALOG` | Versioned catalogue mirror (`catalog_products`, `catalog_state`), devices, scheduled catalogue backups (`catalog_backups`), schema in `migrations/` | `Pos` catalogue flush, device endpoints, cron, platform admin |
| Browser IndexedDB (`sns-pos-<slug>`) | — | Local catalogue copy (products, stock levels, cursor/version), per device | `public/js/catalog.js` |
| Browser localStorage / service worker cache | — | Session, offline sales queue (`sns_offline_*`), cached API GETs | `public/js/app.js`, `public/js/offline.js`, `public/js/sw.js` |

The `Pos` Durable Object is the single writer for all business data. D1 and
IndexedDB are derived copies. Nothing in the browser or D1 may write business tables
directly.

### Stock model

* `stock_levels(product_id, branch_id, qty)` is the authoritative quantity per branch
  (`WITHOUT ROWID`, so one write per level row instead of table + primary-key index).
* `stock_moves` is the append-only ledger for real stock changes (sale, refund, void,
  purchase, adjustment, transfer). New products created by a bulk import seed their
  opening quantity in `stock_levels` directly; the import audit row records the batch,
  and later stock changes on those products write normal moves.
* `products.stock` is the sum of branch levels; with one branch `setStock` writes the
  new level directly without a `SUM()` query.
* `low_stock_index(branch_id, product_id, name_ar, name_en, low_stock, stock)` is
  `WITHOUT ROWID` and holds only products at or below their low-stock level for a
  branch. `setStock` inserts or deletes one row only when that branch crosses the
  threshold (or when an already-low product changes quantity). It never scans the
  index by `product_id`; bulk imports refresh only the products they touched.

### Checkout idempotency

`POST /api/sales` stores `client_ref` in the same `INSERT` as the sale. A partial
unique index `idx_sales_client_ref` on `sales(client_ref) WHERE client_ref IS NOT NULL
AND client_ref <> ''` makes concurrent retries of the same offline sale collapse to one
sale. A replay returns the existing sale without moving stock again. From schema v3
on, databases that already contain duplicate non-empty `client_ref` values still boot:
the unique index is skipped and `idx_sales_client_ref_lookup` (non-unique) is created
instead. Product barcode/SKU duplicate checks and lookups include `AND barcode<>''` /
`AND sku<>''` so the partial indexes are used instead of a full product scan.

### Catalogue sync (D1) and recovery

Product and stock changes collect touched ids in `_catalogCtx` during the request and
are mirrored after the business write succeeds:

* `POST /api/sales` and full-catalogue mirrors run with `ctx.waitUntil(...)`; the
  checkout response does not wait for D1.
* Other product/stock writes await the flush so the next device sync sees the change.
* One drain runs at a time (`_catalogDrain` chain); ids are grouped in chunks of 100
  upserts. D1 `catalog_state.version` is bumped once per drain.
* `catalog_state.product_count` is recounted with `COUNT(*)` only when catalogue
  membership changed (new, deleted or archived/restored product). Stock and price
  mirrors never rescan `catalog_products`.
* If D1 fails, failed ids/removals go back to the front of the queue and are persisted
  in the `settings` row `catalog_dirty` (`ids`, `removed`, `all`, `membership`, `at`).
  When more than 2,000 ids or removals are pending, the row stores `all: true`
  (full-mirror marker) instead of a truncated list, so a retry after eviction copies
  the whole catalogue and marks missing products deleted; nothing is silently dropped.
  The next request into that Durable Object retries; a fresh object after eviction
  loads `catalog_dirty` and retries too. A successful drain clears the row only when
  no newer work is pending. The failure never fails the business operation.
* Device sync (`/api/catalog/sync`) updates `devices.last_seen_at` only when the
  device's cursor advanced or the stored value is older than 10 minutes, so quiet
  polling performs no D1 writes.
* If no `catalog_state` row exists for the store (first device sync after a fresh or
  repaired D1), the full catalogue is mirrored automatically.

Operational notes:
* Retry happens on the next request that reaches the same store; there is no alarm or
  timer. A store that stays idle keeps its dirty work until its next request.
* A D1 outage that changes more than 2,000 distinct products persists a full-mirror
  marker (`all: true`) instead of a truncated id list, and the retry runs
  `mirrorAllCatalog()`. A manual "rebuild cloud catalogue" button is still a
  recommended follow-up, but the full-mirror recovery path is automatic.
* An abrupt process kill *during* a D1 drain (before the failure handler runs) can lose
  the ids that were in flight if they were not already persisted by an earlier failure.
  Normal failures, timeouts and restarts are covered by the persisted retry row.

### Bulk import

* Import requests accept 1 to 2,000 products per call; the browser chunks files by
  1,500 rows. Any size of file (for example 7,000 or 10,000 rows) goes through the
  same chunked loop.
* Within a chunk transaction, FTS triggers are dropped, new products are inserted with
  their opening `stock_levels` row (no per-row opening `stock_moves` row), and only the
  touched product ids are refreshed in `low_stock_index` (not a full rebuild). FTS is
  rebuilt only when a name, barcode or SKU changed; triggers are always recreated. If
  nothing changed, only the chunk audit row is written.
* An invalid row rolls back the whole chunk; earlier chunks stay committed and are
  reported so the user can fix and re-run (re-running is idempotent: unchanged rows are
  skipped).
* Measured in local `wrangler dev` (schema v4, fresh store, 1,500-row browser chunks):
  3,000 rows = **10,214 rows written** (31,493 read, 2 requests);
  10,000 rows = **34,050 rows written** (263,820 read, 7 requests, about 2.8 s).
  On the 100,000/day free write limit that is 34.1% for 10,000 products, leaving about
  65,000 writes (roughly 1,900 three-line sales at 33 writes each).

## 2. Schema and migrations

`POS_SCHEMA_VERSION` is currently `4`. On boot, inside one synchronous transaction, the
`Pos` object:

1. Creates missing tables (`CREATE TABLE IF NOT EXISTS`).
2. Adds missing columns with guarded `ALTER TABLE` (`client_ref` on `sales` from v3).
3. Creates the kept indexes, then drops removed indexes (see section 5).
4. Creates the unique `idx_sales_client_ref` (or the non-unique lookup fallback if
   legacy duplicates exist).
5. Schema v4 lean storage migration (existing databases only): rebuilds `products`
   without `AUTOINCREMENT`, rebuilds `stock_moves` without `AUTOINCREMENT` (creating
   `idx_stock_moves_product`), rebuilds `stock_levels` and `low_stock_index` as
   `WITHOUT ROWID`, and drops the server browse/sort indexes. All rows and ids are
   preserved.
6. Recreates FTS triggers, including the guarded `products_fts_au` update trigger.
7. Rebuilds FTS if the catalogue exists and `fts_built` is not set; rebuilds
   `low_stock_index` once if `low_stock_built` is not set; inserts default settings;
   creates the default branch and fills missing `stock_levels` rows.
8. Writes `schema_version = 4`.

Later cold starts see `schema_version = 4` and skip the whole block. The D1 schema is
separate: apply `migrations/0001_catalog.sql` and `migrations/0002_backups.sql` with
`wrangler d1 migrations apply` before deploying the Worker.

The v4 migration runs once per existing store on its first request after deployment.
In a local `wrangler dev` simulation on a v3 store with 4,833 imported products, the
first request (login) wrote **27,256 rows** and read 73,829 rows once (copying products,
levels, moves and indexes; the old 4,833-product import itself had written 75,359).
Fresh stores start at v4 with no migration copy.

Verified by `tests/migration.test.js`:
* v2 database with real data migrates to v4 and keeps every row, id and stock move
  (T15);
* v2 database with duplicate non-empty `client_ref` boots and keeps both sales;
* fresh database is created at v4 and later cold starts run no DDL.

## 3. Quotas (Cloudflare Workers Free plan)

Daily limits reset at 00:00 UTC. Exceeding a hard limit makes further operations of
that type fail, so checkout stops working once the cap is reached.

| Service | Metric | Free daily limit | Notes |
| --- | --- | --- | --- |
| Durable Objects (SQLite) | rows read | 5,000,000 | Billing/cursor based (`rowsRead`), not HTTP request count |
| Durable Objects (SQLite) | rows written | 100,000 | Every INSERT/UPDATE/DELETE/index/FTS write counts |
| Durable Objects | requests | 100,000 | HTTP calls, RPC, alarms |
| D1 | rows read | 5,000,000 | Same metric D1 bills for |
| D1 | rows written | 100,000 | Same metric D1 bills for |
| D1 | queries per Worker invocation | 50 | Free plan subrequest/query limit; large imports are chunked 1,500 rows |
| D1 | storage | 5 GB total / 500 MB per database | Catalogue mirror and catalogue backups live here |

The limits are compiled into `dev-tools/quota-check.mjs` and can be overridden with
`DO_ROWS_READ_LIMIT`, `DO_ROWS_WRITTEN_LIMIT`, `DO_REQUESTS_LIMIT`,
`D1_ROWS_READ_LIMIT`, `D1_ROWS_WRITTEN_LIMIT` if the plan changes.

### Quota monitor

`dev-tools/quota-check.mjs` queries today's UTC usage with the Cloudflare GraphQL
Analytics API:

* Durable Objects: `durableObjectsPeriodicGroups` (`sum.rowsRead`, `sum.rowsWritten`)
  and `durableObjectsInvocationsAdaptiveGroups` (`sum.requests`) for the POS namespace.
* D1: `d1AnalyticsAdaptiveGroups` (`sum.rowsRead`, `sum.rowsWritten`, `readQueries`,
  `writeQueries`) for the catalogue database.

It prints a table, writes a Markdown table to `$GITHUB_STEP_SUMMARY` when running in
Actions, emits `::warning::` annotations at 60% and `::error::` annotations at 80%.
Exit code is 0 below the alert threshold and 1 at/above 80%.

`.github/workflows/quota-monitor.yml` runs the check every two hours (`17 */2 * * *`
UTC) and on manual dispatch. It uses the repository secrets `CLOUDFLARE_API_TOKEN`
(Account Analytics: Read is sufficient; the deploy token already works) and
`CLOUDFLARE_ACCOUNT_ID`. A failed run is the alert: GitHub notifies repository owners
through the normal Actions failure notification; check the run summary table for which
metric crossed the threshold.

Run locally (the account ID is not a secret but keep tokens out of commits):

```bash
CLOUDFLARE_ACCOUNT_ID=<account id> CLOUDFLARE_API_TOKEN=<token> npm run quota
QUOTA_JSON=1 CLOUDFLARE_ACCOUNT_ID=<account id> CLOUDFLARE_API_TOKEN=<token> node dev-tools/quota-check.mjs
```

Measured production usage before deployment (2026-12-22, checked 06:12 UTC):
DO rows read 537,450 (10.7%), DO rows written **151,486 (151.5%, ALERT)**,
DO requests 258, D1 rows read 69,915 (1.4%), D1 rows written 19,197 (19.2%).
The account already exceeded the free DO write limit for the day before this work was
deployed; the optimisations in this branch reduce writes per operation (see the
optimisation report), and deploying is urgent.

## 4. Diagnostics (`GET /api/diagnostics`)

* Restricted to users with `settings.manage` (owner). Other roles get 403.
* Read-only: it reads in-memory counters and performs no database writes; the response
  contains no store or customer data, only operation names and counts.
* `source` is `sqlite_cursor_counters`. Every SQL statement in the `Pos` object goes
  through one thin wrapper that calls `toArray()` (so cursor counters are final) and
  adds `cursor.rowsRead` / `cursor.rowsWritten` to the current request metric. This is
  the same counter Cloudflare bills for.
* `totals` accumulates `requests`, `queries`, `rows_read`, `rows_written` since the
  Durable Object started.
* `operations` lists up to 40 operations sorted by writes then reads:
  `operation` (method + path with numeric ids replaced by `:id`), `is_write`,
  `requests`, `queries`, `rows_read`, `rows_written`, `avg_rows_read`,
  `avg_rows_written`, `max_rows_read`, `max_rows_written`, `avg_ms`,
  `largest_query` (fingerprinted SQL of the query with the most rows read), `last_at`.
* `cache` shows in-memory cache entries and hit/miss counts.

Limitations:
* Counters live in memory. They reset when the Durable Object is evicted or restarted,
  so `since` is the start of the current instance, not the start of the day. Use the
  quota monitor for daily billed totals.
* `rowsRead` is an upper bound of scanned rows, not returned rows; an index range scan
  counts rows examined. This is the metric Cloudflare bills.
* Metrics are stored per Durable Object instance while a request awaits I/O. If two
  requests to the same store overlap during an `await`, their per-operation split is
  approximate; totals remain exact. The store's write path stays serialized.
* The node:sqlite test shim reports rows returned/affected rather than real SQLite
  cursor scans, so absolute figures in the report come from a local `wrangler dev`
  (workerd) instance, not from the unit tests.

## 5. Index review

Evidence: `dev-tools/explain-indexes.mjs` (3,000-product in-memory catalogue, old vs
new index set), output saved in `docs/measurements/explain-indexes.txt`. Every removed
index was checked with `EXPLAIN QUERY PLAN`; `SELECT`, `INSERT`, `UPDATE`, `DELETE`,
joins and report queries were reviewed, and the FTS tables/triggers were left intact.

Schema v3 removed 11 indexes: `idx_products_active_cat_name_en`,
`idx_products_active_cat_name_ar`, `idx_products_active_price`,
`idx_products_active_supplier`, `idx_products_active_unit`, `idx_stock_levels_branch`,
`idx_sale_items_product`, `idx_return_items_product`, `idx_purchase_items_product`,
`idx_customers_customer`, `idx_suppliers_supplier`.

Schema v4 removed 6 more: `idx_products_active_cat`, `idx_products_active_name_en`,
`idx_products_active_name_ar`, `idx_products_active_expiry`,
`idx_stock_moves_branch_ts`, `idx_low_stock_branch_stock`. The four product browse
indexes cost one row write per product per index on every bulk import while the POS
reads its full list from IndexedDB; the low-stock table is small enough to sort without
its extra index, and the branch/date movement report scans the ledger only when opened.
On products only the two lookup indexes remain: `idx_products_barcode` and
`idx_products_sku` (partial, `WHERE barcode/sku <> ''`).

Still kept: `idx_sale_items_sale`, `idx_return_items_return`, `idx_purchase_items_purchase`,
`idx_sales_branch_ts`, `idx_sales_branch_status_ts`, `idx_sales_ts`,
`idx_returns_branch_ts`, `idx_expenses_branch_ts`, `idx_stock_moves_product`,
`idx_purchases_ts`, `idx_purchases_supplier`, `idx_audit_ts`, `idx_alerts_branch`,
`idx_cash_sessions_branch_status`, `idx_cash_moves_session`, `idx_payments_sale`,
`idx_print_jobs_status`, `idx_change_requests_status`, plus the new partial unique
`idx_sales_client_ref`.

Accepted trade-offs:
* Server-side list fallback with any sort or category filter now scans active products
  and sorts with a temp B-tree. The POS reads IndexedDB first when the local catalogue
  is ready; these plans only run on a cold browser before first sync, or on non-POS
  views/admin pages. On 10,000 products one admin list load is about 10,000 rows read
  (well inside the 5M/day read limit) and writes nothing. If server-side sorting
  becomes hot, add a covering index back for that specific sort instead of all six.
* The stock movement report across branches/dates scans `stock_moves`; per-product
  history still uses `idx_stock_moves_product`.
* Product ids no longer use `AUTOINCREMENT`; archived/deleted unused products may have
  their id reused only if they are the highest id. Sales and stock history keep their
  references to archived products, so normal operation never reuses an id that history
  still points to.
* `sale_items`, `return_items` and `purchase_items` no longer have a `product_id`
  index. The product delete "used" check reads `stock_moves(product_id, branch_id)`
  first and only falls back to `sale_items` for restored data that has no stock moves.
* Partial-index queries must include the index predicate (`barcode<>''`, `sku<>''`,
  `client_ref<>''`) or SQLite cannot use the index. The barcode/SKU lookup queries use
  `INDEXED BY idx_products_barcode` / `idx_products_sku` so the planner cannot fall
  back to scanning `(active, expiry)`.

## 6. Backups and recovery

There are two different backups; they are not interchangeable:

| Backup | Created by | Contains | Restore path |
| --- | --- | --- | --- |
| Scheduled D1 catalogue backup | Worker cron `0 2 * * *` (02:00 UTC), stored in D1 `catalog_backups` | **Catalogue only** (`catalog_products` mirror: product fields + stock levels) with version and SHA-256 | Store owner: D1 backups (`GET/POST /api/backups`, `POST /api/backups/:id/restore`) |
| Manual full JSON backup | Owner: Products/Backup section → Download backup (`GET /api/backup`) | Products, sales, payments, sale items, returns, purchases, stock levels/moves, customers, suppliers, settings, etc. from the Pos database | Owner: Backup section → Restore from JSON (`POST /api/backup/restore`) |

The UI hint now states that the full JSON file includes products, sales, stock,
customers and settings. The D1 cron is not a full business backup and does not contain
sales, customers, debt or settings. D1 Time Travel keeps point-in-time history for 7
days on the Free plan (30 days on Paid) and can restore the whole catalogue database.
D1 backups only cover the catalogue mirror; the authoritative store data lives in the
`Pos` Durable Object.

Recovery runbook:
* **D1 mirror failure / stale devices:** fix D1 availability; the next request to the
  store retries `catalog_dirty` automatically. Check `GET /api/diagnostics` for catalog
  flush errors in `wrangler tail`. If a full rebuild is needed, clear/restore the
  store's `catalog_state` row or use D1 Time Travel, then the next device sync performs
  a full mirror.
* **Quota exhaustion (D1 or DO):** wait for 00:00 UTC reset or upgrade the plan. Check
  `npm run quota`; the quota workflow fails at 80% so there is time to act. Local
  offline sales stay queued in the browser until sync succeeds.
* **Lost or corrupted Pos data:** restore the latest full JSON backup in the app
  (`POST /api/backup/restore`). Verify totals, stock levels, sales count. Then trigger a
  catalogue mirror (device sync with a fresh browser, or clear `catalog_state` for the
  tenant so the next device sync mirrors everything).
* **Bad deployment:** `wrangler rollback` (or redeploy the previous commit). The schema
  change is additive (`client_ref` column, new indexes, dropped indexes). An older
  Worker can open a v3 database: extra column and indexes are ignored; the unique
  `client_ref` index stays but does not block writes unless duplicate non-empty
  `client_ref` values are inserted by code that does not deduplicate. Roll back only
  if needed; do not delete data.

## 7. Deployment plan

Nothing in this branch has been pushed or deployed. Follow this checklist when the
implementation report is approved:

1. Pull/merge the branch into the deployment line (`origin/freebuff/52c6568e7947aa95b7adc159`
   head `ef2e9aa`); do **not** merge the older `c4d48e9` line.
2. `npm test` must pass (68 tests, including T1–T17, T10c and the existing suite).
3. Back up production first: download a full JSON backup from the store and let the
   nightly D1 catalogue backup finish.
4. Apply D1 migrations (additive, no destructive change):
   `npx wrangler d1 migrations apply sns-pos-catalog --remote`.
5. Dry run: `npx wrangler deploy --dry-run`.
6. Deploy: `npx wrangler deploy` (or merge to `master` and let `deploy.yml` run).
7. Smoke test on a real store: login, barcode lookup, 3-line sale, refund, void, stock
   adjustment, product edit, device sync, and check `GET /api/diagnostics`.
8. Monitor `npm run quota` / the Quota Monitor workflow and DO error logs for the first
   day; confirm DO rows written drops below the 100k daily limit and no `catalog_dirty`
   retries loop.
9. Rollback plan: `wrangler rollback` to the previous version; database remains
   compatible.

## 8. Local commands

```bash
npm test                         # full suite with Node test runner + cloudflare:workers shim
npm run test:indexes             # EXPLAIN QUERY PLAN old vs new indexes
npm run quota                    # current UTC-day Cloudflare quota table (needs secrets)
npm run measure                  # cursor-counter measurements against wrangler dev (default http://127.0.0.1:8799)
npx wrangler dev --port 8799 --ip 127.0.0.1 --persist-to /tmp/pos-state   # local instance
npx wrangler d1 migrations apply sns-pos-catalog --local --persist-to /tmp/pos-state
```

`tests/helpers/` provides the Node loader that maps `cloudflare:workers` to a shim and
a `node:sqlite`-backed Durable Object state. See `docs/DB-OPTIMIZATION-REPORT.md` for
the full change list, test matrix and before/after measurements.
