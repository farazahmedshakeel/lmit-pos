# Database optimisation, reliability and architecture report

Date: 2026-12-22
Branch: `work/db-optimization` (based on `origin/freebuff/52c6568e7947aa95b7adc159`, head `ef2e9aa`)
Status: implemented and verified locally; **not committed, pushed or deployed** (waiting for approval).
Old line `c4d48e9` was deliberately **not** merged.

---

## 1. Summary

All 12 Section I changes, all 17 Section K integration tests, and the Section L
operational tooling are implemented on top of `ef2e9aa`. The root cause of the quota
drain was identified and removed: stock changes (sales, refunds, voids, adjustments,
transfers, imports, product edits) rescanned `low_stock_index` by `product_id` (no usable
index), product duplicate checks rescanned the whole product table, and every D1 mirror
flush ran `COUNT(*)` over `catalog_products`. Measured with real workerd SQLite cursor
counters on a 3,000-product store:

| Operation | rowsRead before | rowsRead after | Change | rowsWritten before | rowsWritten after | Change |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 3-line sale | 2,484 | 56 | -97.7% | 43 | 39 | -9.3% |
| Refund (1 line, cash) | 853 | 49 | -94.3% | 21 | 20 | -4.8% |
| Stock adjustment (-1) | 823 | 16 | -98.1% | 9 | 9 | 0% |
| Stock transfer (2 units, 2 branches) | 1,652 | 40 | -97.6% | 17 | 19 | +2 rows (extra mirror bookkeeping) |
| Void (3 lines) | 2,481 | 56 | -97.7% | 26 | 26 | 0% |
| Product update (price) | 3,830 | 23 | -99.4% | 17 | 10 | -41.2% |
| Product create | 4,639 | 29 | -99.4% | 25 | 19 | -24.0% |
| Large import (3,000 rows, 2×1,500 chunks) | 45,160 | 34,000 | -24.7% | 63,206 | 42,414 | -32.9% |
| Server product list (80 rows fallback) | 8 | 8 | 0% | 0 | 0 | 0% |
| Barcode lookup | 4 | 4 | 0% | 0 | 0 | 0% |

(Import totals are for 2 requests; per row: 15.1 → 11.3 rows read, 21.1 → 14.1 rows
written. Barcode lookup was measured separately on the baseline and after; an
`INDEXED BY` guard was added so the planner cannot choose the `(active, expiry)` scan.)

### Schema v4 follow-up: lean bulk import (current HEAD)

After the first deployment, schema v4 reduced import cost further without any paid
service. Local `wrangler dev` measurements, fresh store, same 1,500-row browser chunks
(raw JSON: `docs/measurements/measure-v4-3000.json`, `measure-v4-10000.json`):

| Operation | rowsRead before v4 | rowsRead v4 | rowsWritten before v4 | rowsWritten v4 | v4 vs baseline writes |
| --- | ---: | ---: | ---: | ---: | ---: |
| Large import (3,000 rows, 2 chunks) | 34,000 | 31,493 | 42,414 | **10,214** | **-83.8%** (from 63,206) |
| Large import (10,000 rows, 7 chunks) | ~113,000 (est.) | **263,820** | ~141,000 (est.) | **34,050** | **-75.9%** (est.) |
| 3-line sale | 56 | 41 | 39 | 33 | -23.3% (from 43) |
| Refund (1 line, cash) | 49 | 38 | 20 | 18 | -14.3% (from 21) |
| Stock adjustment (-1) | 16 | 11 | 9 | 7 | -22.2% |
| Stock transfer | 40 | 32 | 19 | 12 | -29.4% (from 17) |
| Void (3 lines) | 56 | 43 | 26 | 20 | -23.1% |
| Product update (price) | 23 | 21 | 10 | 6 | -64.7% (from 17) |
| Product create | 29 | 22 | 19 | 11 | -56.0% (from 25) |
| Server product list (80 rows fallback) | 8 | 11 | 0 | 0 | 0% |

The 10,000-row import took 7 requests, 2.85 s locally, and used **34.1% of the free
daily DO write cap** and 5.3% of the free daily read cap. Three thousand rows use
10.2% of the daily write cap. A 10,000-row import leaves about 65,000 writes
(~1,900 three-line sales at 33 writes each) on a fresh free day.

What changed in schema v4:
* `products` no longer has `AUTOINCREMENT` (it wrote an extra SQLite sequence row per
  imported product); `stock_moves` also drops `AUTOINCREMENT`.
* `stock_levels` and `low_stock_index` are `WITHOUT ROWID` (one B-tree row per level /
  low-stock row instead of table + primary-key index).
* Product browse/sort indexes (`active, category`, `active, name_en`, `active,
  name_ar`, `active, expiry`) and `idx_stock_moves_branch_ts`,
  `idx_low_stock_branch_stock` are dropped; product lookup keeps only partial barcode
  and SKU indexes. The browser uses its local IndexedDB catalogue for browse/sort.
* New products imported in bulk seed `stock_levels` directly with no per-product
  opening `stock_moves` row; the batch is recorded in `audit_log`, and every later
  stock change on those products still writes a move.
* Import refreshes `low_stock_index` only for touched product ids (90-id chunks) rather
  than deleting and re-inserting the whole low-stock table every chunk.
* FTS is rebuilt only when a name, barcode or SKU changes; triggers are always restored.

One-time migration cost: on a simulated v3 store with 4,833 imported products, the
first post-deploy request (login) wrote **27,256 rows** once (plus 73,829 reads) to
rebuild `products`, `stock_moves`, `stock_levels` and `low_stock_index`. A free-plan
first day with that migration plus a 10,000-row import is ~61,300 writes (61% of the
daily cap), still leaving ~38,700 writes (~1,170 three-line sales). Fresh stores have
no migration copy. `products` id reuse only affects an unused highest id after a hard
delete; archived products keep their ids and all sale/stock history references stay
valid.

The production account was already over the free Durable Objects write limit for
2026-12-22 when checked at 06:12 UTC: **151,486 rows written = 151.5% of the 100,000
daily limit** (rows read 537,450 = 10.7%; D1 rows read 69,915 = 1.4%, D1 rows written
19,197 = 19.2%). Deploying this branch should be treated as urgent; the daily limit
resets at 00:00 UTC.

Key deliverables:
* Code changes: `worker.js`, `public/js/catalog.js`, `public/js/app.js`,
  `public/js/offline.js`, `package.json`.
* New tooling: `dev-tools/quota-check.mjs`, `dev-tools/measure.mjs`,
  `dev-tools/explain-indexes.mjs`, `.github/workflows/quota-monitor.yml`.
* Docs: `docs/DATABASE-OPERATIONS.md`, this report, and raw evidence in
  `docs/measurements/` (`measure-before.json`, `measure-after.json`,
  `explain-indexes.txt`).
* Tests: `tests/helpers/` harness and 6 new test files; full suite **68/68 passing**
  (40 existing tests + 28 new tests/assertions groups covering T1–T17, T10c and more).

---

## 2. Implemented changes (Section I + own improvements)

### 2.1 Checkout idempotency and stock integrity (T1–T3, T8–T9)
* `sales.client_ref` column added to schema (v3) and to the single `INSERT` of the sale.
* Partial unique index `idx_sales_client_ref` makes concurrent retries collapse to one
  sale. A replay returns the existing sale without moving stock.
* Legacy databases with duplicate non-empty `client_ref` values still boot: the unique
  index is skipped and `idx_sales_client_ref_lookup` (non-unique) is created.
* Inside the checkout transaction, stock is re-checked after aggregating per-product
  quantities; out-of-stock throws `400 out_of_stock` and no partial sale is written.
* Unique-conflict errors during insert are caught and the existing sale is returned.
* Checkout lookup uses `WHERE client_ref=? AND client_ref<>''` so the partial index is
  actually used (without it SQLite scans all sales).
* Void restores only `sold - returned` quantity (never double-restores refunded units).
* Refund/void stock updates keep branch levels, `products.stock`, moves and the
  low-stock index consistent.

### 2.2 Stock write path (T6, T7, T14)
* New `setStock` / `adjustStock` helpers:
  * no-op when the new quantity equals the current quantity (no level, move, product or
    index write);
  * single-branch stores skip the `SUM()` query; `products.stock` is updated only when
    the total changes;
  * `low_stock_index` is touched only when this branch crosses the low level (or an
    already-low product changes quantity), using `(branch_id, product_id)` lookups;
  * `branchCount()` is cached for 60 seconds and invalidated on branch changes;
  * stock adjustment route skips writes and audit when the quantity is unchanged.
* Void/refund/transfer use the same helpers; the stock ledger and totals stay exact.

### 2.3 Low-stock index, FTS and import (T12, T13)
* Import request cap is 2,000 rows (`Send between 1 and 2000 products per request.`);
  the browser chunks by 1,500 rows.
* Within an import chunk transaction: FTS triggers are dropped, new rows and their
  opening stock levels are written (no per-product opening move), only touched ids are
  refreshed in the low-stock index, and FTS is rebuilt only when a name/barcode/SKU
  changed; triggers are always recreated. An unchanged import performs no
  product/stock/FTS writes, only its chunk audit row, and still restores the triggers.
  (Schema v4 supersedes this further; see the v4 follow-up table in §1.)
* New guarded `products_fts_au` trigger: an `UPDATE` that sets name/barcode columns to
  their existing values (price/stock edit) does not rewrite the FTS entry.
* Product POST only refreshes low-stock index when opening stock is zero; PUT only
  refreshes it when name, low-stock or active changed (a price edit no longer scans the
  low-stock index).
* Product delete "used" check reads `stock_moves(product_id,branch_id)` first and only
  falls back to `sale_items` for restored data without moves; archive/delete remove
  low-stock index rows by `(product_id)`.

### 2.4 D1 catalogue sync reliability (T10, T10b)
* Catalogue dirty ids are collected per request (`_catalogCtx`) instead of global
  mutable fields, and flushed after the business write succeeds.
* `POST /api/sales` and full mirrors use `ctx.waitUntil(...)`; checkout does not wait
  for D1. Other product/stock writes await the flush.
* Drains are serialized (`_catalogDrain` chain), upsert in chunks of 100, and bump
  `catalog_state.version` once per drain.
* `catalog_state.product_count` is recomputed only when membership changed (insert,
  delete, archive/restore) — no more `COUNT(*) FROM catalog_products` on every stock or
  price change.
* On failure, failed ids are re-queued, persisted to `settings.catalog_dirty`
  (`ids`, `removed`, `all`, `membership`, `at`; over 2,000 ids stores `all: true` for a
  full-mirror retry instead of truncating), and retried on the next request or after DO
  eviction/restart. The row is cleared only when no newer work is pending. The business
  write still succeeds.
* Device sync (`catalogRead`) selects only needed device columns and updates
  `devices.last_seen_at` only when the cursor advanced or the stored value is older than
  10 minutes — quiet register polling causes zero D1 writes.
* GET routes and admin reads do not bump the catalogue version.
* First device sync with no `catalog_state` performs a full mirror.

### 2.5 Index review and schema v3 (T15)
* `dev-tools/explain-indexes.mjs` compares old vs new plans on a 3,000-product
  catalogue. 11 indexes were dropped after review (list and trade-offs in
  `docs/DATABASE-OPERATIONS.md` §5): duplicate PK/prefix indexes and sort-only indexes
  whose sort is now done in IndexedDB.
* `POS_SCHEMA_VERSION = 3` boot migration: guarded `ALTER TABLE` for `client_ref`,
  creates kept indexes, drops the 11 removed indexes, creates the client_ref index or
  fallback, rebuilds FTS triggers, low-stock index and FTS once as needed; later cold
  starts run no DDL.
* Fixed latent partial-index performance bugs: product duplicate checks now include
  `AND barcode<>''`; barcode/SKU lookup queries use `INDEXED BY idx_products_barcode` /
  `idx_products_sku` so SQLite cannot choose the `(active, expiry)` scan.

### 2.6 Diagnostics and query efficiency (T14, T16)
* Every SQL statement in the `Pos` object goes through `_meteredSql`, which calls
  `toArray()` and accumulates real `cursor.rowsRead` / `cursor.rowsWritten` per request
  and in totals. No database writes are added.
* `run()` uses `INSERT ... RETURNING id` instead of a trailing `SELECT
  last_insert_rowid()`.
* `sessionSummary` groups payments with one chunked `SELECT sale_id, method,
  SUM(amount) ... WHERE sale_id IN (...)` (chunks of 400) instead of one query per sale.
* `cacheGet(persist)` tracks persisted `pcache:` keys; `cacheDrop` and `cacheClear`
  delete the matching persisted settings rows, so a DO wake cannot resurrect stale
  cached data.
* `GET /api/diagnostics`: owner-only (`settings.manage`), read-only, returns
  `source: 'sqlite_cursor_counters'`, totals, per-operation metrics (requests, queries,
  rows read/written, averages, max, largest query, average ms), cache stats, and no
  store/customer data. `estimated_rows` was removed.

### 2.7 Browser stock write-through and polling (T11, T17)
* `public/js/catalog.js`: new `adjustLocalStock(id, qtyDelta, branchId)` updates memory,
  barcode/id maps and the IndexedDB record immediately (with error handling and a
  fallback to the product's existing level/branch 1).
* `public/js/app.js`:
  * after a sale (online and offline queue), void and return, the local catalogue is
    adjusted immediately with `adjustLocalStock`;
  * `loadData({forceSync})` uses the local IndexedDB catalogue when ready instead of
    fetching `/api/products` on every load/poll; `syncLocalCatalog({silent,force})`
    throttles attempts (3 seconds) and forces sync after product changes and after the
    offline queue flushes;
  * polling interval reduced from 45 s to 180 s; returns refresh with `forceSync`;
  * backup hint text explains that the full JSON backup includes products, sales,
    stock, customers and settings;
  * no layout redesign.
* `public/js/offline.js`: queue flush calls `loadData({ forceSync: true })` so stock and
  device state catch up after reconnect.
* Sync cursor is saved in the same IDB transaction as the product batch, so an
  interrupted multi-page sync resumes from the saved cursor without duplicates or gaps.

### 2.8 Quota monitoring (Section L)
* `dev-tools/quota-check.mjs`: queries today's UTC usage from Cloudflare GraphQL
  (`durableObjectsPeriodicGroups` for DO rowsRead/rowsWritten,
  `durableObjectsInvocationsAdaptiveGroups` for DO requests,
  `d1AnalyticsAdaptiveGroups` for D1 rowsRead/rowsWritten/query counts). Prints a
  table, writes the GitHub job summary, emits `::warning::` at 60% and `::error::` at
  80%, exits 1 at/above 80%.
* `.github/workflows/quota-monitor.yml`: every 2 hours at :17 UTC and manual dispatch,
  using `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`; a failed run is the alert.
* Verified live against the production account at 06:12 UTC on 2026-12-22 (output in
  §1 above) — it correctly reported the existing DO write limit breach.
* `docs/DATABASE-OPERATIONS.md` documents data stores, stock invariants, sync recovery,
  migrations, quotas, diagnostics, index review, backups (D1 catalogue-only cron vs
  manual full JSON), recovery runbook and deployment checklist.

### 2.9 Additional improvements beyond the audit list
* Fixed product duplicate checks that scanned all products on create/update (3,000-row
  scans → index lookups) — visible in the product create/update measurements.
* Added `INDEXED BY` guards to barcode/SKU lookup.
* Void now restores only unreturned quantity.
* Legacy duplicate `client_ref` fallback index so old databases boot safely.
* Grouped `sessionSummary` payment query.
* `explain-indexes.mjs` fixed and extended with duplicate-check, client_ref and
  low-stock rebuild queries using the real SQL from the Worker.

---

## 3. Test results

Command: `npm test` (`node --import ./tests/helpers/register.mjs --test tests/*.test.js`)
Result: **tests 68, pass 68, fail 0** (~10 s).

Harness (`tests/helpers/`): Node v24 `node:sqlite` + module loader mapping
`cloudflare:workers` to a shim; runs real `worker.js` fetch routes on a fake Durable
Object state and fake D1 (with failure injection and statement log). Existing 40 tests
from `agent`, `catalog`, `import`, `pos-core`, `printing`, `zatca` all pass unchanged.

New tests and Section K mapping:

| Test | File | Result |
| --- | --- | --- |
| T1 same `client_ref` twice returns first sale, stock moved once | checkout-integrity.test.js | pass |
| T2 concurrent same `client_ref` creates one sale | checkout-integrity.test.js | pass |
| T3 two registers selling last unit cannot oversell | checkout-integrity.test.js | pass |
| T4 refund after stock change restores level, refuses over-return | checkout-integrity.test.js | pass |
| T5 void restores only unreturned quantity, cannot run twice | checkout-integrity.test.js | pass |
| T6 stock adjustment keeps levels/totals/moves/low-stock index consistent | checkout-integrity.test.js | pass |
| T7 transfer between branches keeps total | checkout-integrity.test.js | pass |
| T8 replayed offline sale accepted once | checkout-integrity.test.js | pass |
| T9 rejected offline replay stores no reference, can retry after restock | checkout-integrity.test.js | pass |
| T10 failed D1 mirror persisted and retried | catalog-d1.test.js | pass |
| T10b pending mirror survives DO restart | catalog-d1.test.js | pass |
| Device sync: no write on quiet poll, pagination, deletions, membership count | catalog-d1.test.js | pass |
| GET routes do not bump catalogue version | catalog-d1.test.js | pass |
| T11 interrupted IndexedDB sync resumes cursor, no duplicates; local stock write-through persists | local-catalog.test.js | pass |
| T12 4,833-row chunked import idempotent, FTS and low stock exact; unchanged import writes only audit rows | import-indexes.test.js | pass |
| T13 import writes only changed rows/moves | import-indexes.test.js | pass |
| Import validation: 2,000 cap, rollback on bad row, FTS triggers survive failure | import-indexes.test.js | pass |
| Index review: kept indexes exist, write-amplifying indexes gone | import-indexes.test.js | pass |
| T14 price edit writes product+audit only; zero-change stock edit writes nothing | import-indexes.test.js | pass |
| Diagnostics measured, read-only, no data leak; T16 role permissions (incl. device registration) | diagnostics-permissions.test.js | pass |
| Register summary groups payments in one query, totals match | diagnostics-permissions.test.js | pass |
| T15 v2→v3 migration keeps data; legacy duplicate client_ref boots; fresh v3 no DDL on cold start | migration.test.js | pass |
| T17 local catalogue results match server productList across filters/sorts/stock | local-catalog.test.js | pass |

Other checks run:
* Syntax check: `worker.js`, `public/js/app.js`, `public/js/catalog.js`,
  `public/js/offline.js` all pass `node --input-type=module --check`.
* `npx wrangler deploy --dry-run`: passes (75 assets, 343.92 KiB / 78.17 KiB gzip;
  bindings POS, PLATFORM, CATALOG, ASSETS).
* Index review script: `npm run test:indexes` exits 0; plans and dropped/kept lists in
  `docs/measurements/explain-indexes.txt`.
* Quota script: live run against the production account (table in §1).

---

## 4. Before/after measurements (method)

Baseline: detached worktree of `HEAD` (`ef2e9aa`) with an identical passive SQLite
cursor-counter wrapper and a diagnostics response with the same shape; no business
behaviour changed. After: this branch. Both ran in `wrangler dev` (workerd) with fresh
local persistence and applied D1 migrations, each on a fresh store seeded with 3,000
imported products (plus 3 seed products), measuring one operation per snapshot with
`dev-tools/measure.mjs`. Full JSON in `docs/measurements/measure-before.json` and
`measure-after.json`.

Notes:
* rowsRead/rowsWritten are real SQLite cursor counters (`cursor.rowsRead` /
  `cursor.rowsWritten`), the same counters Cloudflare bills for. In the baseline the
  `queries` column was under-counted (base `_noteRead` only counted SELECTs), so query
  counts are not compared here.
* D1 cursor counters are not available in local `wrangler dev`; D1 limits are tracked
  through Cloudflare analytics (quota monitor). The fake D1 statement log in the test
  harness verifies the D1 behaviour: e.g. a sale causes no `COUNT(*)` on
  `catalog_products`, a quiet device sync performs zero `UPDATE devices`, an unchanged
  import writes only one audit row per chunk, and a price update writes one product
  row + audit. Production D1 usage before deployment (2026-12-22 04:00 UTC): 222 read
  queries, 6,465 write queries, 69,915 rows read, 19,197 rows written; post-deployment
  D1 numbers will be visible in the quota monitor and Cloudflare analytics.
* The local workerd baseline and after runs used the same workerd/wrangler version and
  dataset; timings are single-run local numbers and are shown only for context.
* Test shim numbers differ from workerd (node:sqlite shim counts rows
  returned/affected, not scanned), so only the workerd run above is reported as
  measurement.

---

## 5. Remaining risks and limitations

1. **Production quota breach already in progress.** Before deployment the account was
   at 151.5% of the free DO write limit for 2026-12-22 (151,486 / 100,000). Checkout
   writes may already be failing for other stores on the account until 00:00 UTC or a
   plan upgrade. Deploy as soon as approved.
2. **Legacy duplicate `client_ref` databases** get the non-unique lookup index instead
   of the unique one. Idempotency still works for sequential retries, but two truly
   concurrent requests with the same new reference could both insert on such a store
   until duplicate history is cleaned. Boot/data integrity is preserved (tested).
3. **`catalog_dirty` persistence overflow (fixed).** More than 2,000 pending ids or
   removals now persists `all: true` (full-mirror fallback) instead of a truncated list,
   so a restart cannot drop updates (covered by T10c). An abrupt kill during a drain
   before the failure handler runs can still lose in-flight ids that were not already
   persisted. There is no scheduled retry alarm: retry happens on the next request to
   the store. Recommended follow-up: manual full-mirror endpoint/owner button.
4. **Per-operation diagnostics split under overlapping requests.** Counters live in
   memory and reset on DO eviction/restart. Total counts are exact; with two requests
   interleaving during an `await`, their per-operation attribution can mix. Daily
   totals must come from the quota monitor (Cloudflare analytics).
5. **Server-side fallback list scans.** Dropped indexes mean server `productList`
   (any sort/category/filter) scans active products + temp B-tree, and the branch/date
   stock movement report scans `stock_moves`. POS loads from IndexedDB when ready;
   admin/report pages on very large catalogues could read more rows and be slower.
   Measured: 10,000 products import and local catalogue sync work fine; a 10,000-row
   server list reads ~10,000 rows once. Re-add a targeted index only if measured hot;
   this is the trade that cut a 10,000-product import from ~141k writes to 34k.
6. **Device registration** stays open to any signed-in user (cashiers need it to sync
   the local catalogue); listing, rename and revoke require `settings.manage`. A
   malicious/buggy cashier client could register many device tokens. Recommend rate
   limiting or an allow-list in a follow-up.
7. **Hard-delete fallback scan.** Product hard delete checks `stock_moves` first and
   falls back to a `sale_items` scan only for legacy/restored data with no stock moves.
8. **Bulk-import opening history.** New products from a CSV/TSV import have no
   per-product opening `stock_moves` row (their opening level is in `stock_levels`,
   the batch is in `audit_log`). Every change after import still writes a move. If a
   per-product opening ledger row is required for compliance, it costs one move + index
   per stocked imported product (~2 writes each).
9. **D1 full mirror trigger** exists only when `catalog_state` is missing; no explicit
   rebuild route was added (out of scope).
10. **Backup coverage**: the nightly D1 cron backs up the catalogue only, not sales,
   customers, debt or settings. The full JSON backup is manual. This is now documented
   and explained in the UI, but automated full-store backups remain a gap (would need
   export to R2 or another paid/large destination, which was out of scope).

## 6. Deliberately skipped / not done

* No R2, paid services, or storage beyond the Cloudflare free tier.
* No production deployment, no production data change, no push (awaiting approval).
* No UI redesign; only backup hint text and necessary JS behaviour.
* No manual catalogue-full-mirror endpoint or device registration rate limit (listed
  as follow-ups; avoided adding unrequested routes).
* Existing `c4d48e9` work was not merged.
* D1 post-deployment analytics are not included because they can only be observed after
  deployment (not allowed yet); the monitor will report them.
* No changes to ZATCA, printing, offline queue format, barcode scanning or permissions
  beyond the device/diagnostics rules tested.

## 7. Recommendations

1. Deploy this branch promptly (quota breach); verify the quota workflow shows DO rows
   written well under 100k the next UTC day.
2. Enable a second daily check around 20:00–22:00 UTC, or lower the alert threshold to
   60% for writes, so there is time to act before 00:00 UTC.
3. Check production DO databases for duplicate non-empty `client_ref` (SQL on the
   diagnostics/monitor side) and clean if any; then the unique index is used.
4. Add a manual "rebuild cloud catalogue" action that calls `mirrorAllCatalog()` for
   recovery, and consider raising/persisting the dirty list or adding an alarm retry.
5. Rate-limit device registration per store/user.
6. After deployment, confirm from diagnostics that the top write operations are
   checkout + mirror upsert only, and review the `largest_query` field weekly for new
   scans.
7. Consider automated full-store backups (full JSON or per-table export) to D1/R2 only
   if the user approves paid storage; current free coverage is documented.

---

## 8. Production deployment plan (not yet executed)

1. Review/approve this report.
2. Merge the branch into the deployment line (`origin/freebuff/52c6568e7947aa95b7adc159`
   / `ef2e9aa`); do not merge `c4d48e9`.
3. Download a full JSON backup from each important store; confirm the latest nightly
   D1 catalogue backup exists.
4. Apply additive D1 migrations to production:
   `npx wrangler d1 migrations apply sns-pos-catalog --remote`.
5. `npx wrangler deploy --dry-run` then `npx wrangler deploy` (or merge to `master` to
   use `deploy.yml`). The deploy token needs the existing workflow secrets.
6. Smoke test a real store: login, barcode scan, 3-line sale, replay same `client_ref`,
   refund, void, stock adjustment, product price edit, device catalogue sync, and
   `GET /api/diagnostics` (owner) — confirm rowsRead/rowsWritten look like the after
   numbers.
7. Watch `wrangler tail`/Cloudflare logs and the Quota Monitor for 24 hours; check for
   `Catalog mirror failed` retries and that no store is stuck over quota.
8. Rollback if needed: `wrangler rollback` to the previous Worker version. The v3
   schema is additive and backward compatible; D1 was not destructively changed.

---

## 9. Files changed / added

Modified:
* `worker.js` — schema v3, metered SQL wrapper, diagnostics, stock helpers, FTS guard,
  import optimisation, catalogue sync reliability, checkout idempotency, void fix,
  grouped session summary, cache invalidation, barcode/dup index fixes.
* `public/js/catalog.js` — `adjustLocalStock`.
* `public/js/app.js` — local catalogue reads/sync throttle/force sync, immediate local
  stock updates after sale/void/return/offline sale, poll interval, backup hints.
* `public/js/offline.js` — force catalogue refresh after queue flush.
* `package.json` — test preload + glob, `test:indexes`, `quota`, `measure` scripts.

Added:
* `.github/workflows/quota-monitor.yml`
* `dev-tools/explain-indexes.mjs`, `dev-tools/measure.mjs`, `dev-tools/quota-check.mjs`
* `docs/DATABASE-OPERATIONS.md`, `docs/DB-OPTIMIZATION-REPORT.md`, `docs/measurements/*`
* `tests/helpers/*` and `tests/catalog-d1.test.js`, `tests/checkout-integrity.test.js`,
  `tests/diagnostics-permissions.test.js`, `tests/import-indexes.test.js`,
  `tests/local-catalog.test.js`, `tests/migration.test.js`
* Untracked files from earlier work (`dev-tools/build-catalog.mjs`, `dev-tools/csv/`)
  were left out of the change set. Temporary probe directory `dev-tools/_probe/` was
  removed.
