#!/usr/bin/env node
// Checks today's (UTC) Cloudflare free-plan usage against the daily limits and
// exits non-zero when any metric is at or above the alert threshold.
//
// Required environment:
//   CLOUDFLARE_API_TOKEN   API token with Account Analytics: Read
//   CLOUDFLARE_ACCOUNT_ID  Account ID (also accepted as CF_ACCOUNT_ID)
// Optional:
//   DO_NAMESPACE_ID, D1_DATABASE_ID   override the project defaults
//   QUOTA_WARN_PCT (60), QUOTA_ALERT_PCT (80)
//   QUOTA_JSON=1          print JSON instead of the table
//   GITHUB_STEP_SUMMARY   GitHub Actions job summary file (set automatically)
//
// Run locally: CLOUDFLARE_ACCOUNT_ID=... node dev-tools/quota-check.mjs
const GRAPHQL = 'https://api.cloudflare.com/client/v4/graphql';
const TOKEN = process.env.CLOUDFLARE_API_TOKEN || '';
const ACCOUNT = process.env.CLOUDFLARE_ACCOUNT_ID || process.env.CF_ACCOUNT_ID || '';
const DO_NAMESPACE = process.env.DO_NAMESPACE_ID || '36aa281899d24621bd3202610390dab2';
const D1_DATABASE = process.env.D1_DATABASE_ID || 'a60eee10-09cd-4fce-8bb4-1082361053de';
const WARN_PCT = Number(process.env.QUOTA_WARN_PCT || 60);
const ALERT_PCT = Number(process.env.QUOTA_ALERT_PCT || 80);

// Workers Free / Durable Objects Free daily limits (resets 00:00 UTC).
// Durable Objects SQLite: 5M rows read, 100k rows written, 100k requests.
// D1: 5M rows read, 100k rows written.
const LIMITS = {
  do_rows_read: Number(process.env.DO_ROWS_READ_LIMIT || 5_000_000),
  do_rows_written: Number(process.env.DO_ROWS_WRITTEN_LIMIT || 100_000),
  do_requests: Number(process.env.DO_REQUESTS_LIMIT || 100_000),
  d1_rows_read: Number(process.env.D1_ROWS_READ_LIMIT || 5_000_000),
  d1_rows_written: Number(process.env.D1_ROWS_WRITTEN_LIMIT || 100_000),
};

const QUERY = `query QuotaUsage($account: String!, $namespace: String!, $database: String!, $start: Time!, $end: Time!) {
  viewer {
    accounts(filter: { accountTag: $account }) {
      doRows: durableObjectsPeriodicGroups(limit: 1000, filter: { namespaceId: $namespace, datetime_geq: $start, datetime_leq: $end }) {
        sum { rowsRead rowsWritten }
      }
      doRequests: durableObjectsInvocationsAdaptiveGroups(limit: 1000, filter: { namespaceId: $namespace, datetime_geq: $start, datetime_leq: $end }) {
        sum { requests }
      }
      d1: d1AnalyticsAdaptiveGroups(limit: 1000, filter: { databaseId: $database, datetime_geq: $start, datetime_leq: $end }) {
        sum { readQueries writeQueries rowsRead rowsWritten }
      }
    }
  }
}`;

function fail(message) {
  console.error(message);
  process.exit(2);
}

function evaluate(used, limit) {
  const pct = limit > 0 ? (used / limit) * 100 : 0;
  const status = pct >= ALERT_PCT ? 'ALERT' : pct >= WARN_PCT ? 'WARN' : 'OK';
  return { used, limit, pct: Math.round(pct * 10) / 10, status };
}

function fmt(n) {
  return Number(n || 0).toLocaleString('en-US');
}

async function main() {
  if (!TOKEN) fail('CLOUDFLARE_API_TOKEN is not set.');
  if (!ACCOUNT) fail('CLOUDFLARE_ACCOUNT_ID (or CF_ACCOUNT_ID) is not set.');
  const now = new Date();
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const start = dayStart.toISOString();
  const end = now.toISOString();
  let response;
  try {
    response = await fetch(GRAPHQL, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ query: QUERY, variables: { account: ACCOUNT, namespace: DO_NAMESPACE, database: D1_DATABASE, start, end } }),
    });
  } catch (error) {
    fail(`Quota check request failed: ${error?.message || error}`);
  }
  if (!response.ok) fail(`Cloudflare GraphQL returned HTTP ${response.status}`);
  let payload;
  try { payload = await response.json(); } catch { fail('Cloudflare GraphQL returned invalid JSON.'); }
  if (payload.errors?.length) fail(`Cloudflare GraphQL errors: ${payload.errors.map((e) => e.message || JSON.stringify(e)).join('; ')}`);
  const account = payload.data?.viewer?.accounts?.[0];
  if (!account) fail('Account not found or the token cannot read analytics for it.');

  const doRows = account.doRows || [];
  const doRequests = account.doRequests || [];
  const d1 = account.d1 || [];
  const sumOf = (rows, key) => rows.reduce((total, row) => total + Number(row.sum?.[key] || 0), 0);
  const metrics = {
    do_rows_read: evaluate(sumOf(doRows, 'rowsRead'), LIMITS.do_rows_read),
    do_rows_written: evaluate(sumOf(doRows, 'rowsWritten'), LIMITS.do_rows_written),
    do_requests: evaluate(sumOf(doRequests, 'requests'), LIMITS.do_requests),
    d1_rows_read: evaluate(sumOf(d1, 'rowsRead'), LIMITS.d1_rows_read),
    d1_rows_written: evaluate(sumOf(d1, 'rowsWritten'), LIMITS.d1_rows_written),
  };
  const result = {
    checked_at: end,
    window_start_utc: start,
    account_id: ACCOUNT,
    thresholds: { warn_pct: WARN_PCT, alert_pct: ALERT_PCT },
    metrics,
    d1_queries: { read: sumOf(d1, 'readQueries'), write: sumOf(d1, 'writeQueries') },
    status: Object.values(metrics).some((m) => m.status === 'ALERT') ? 'ALERT' : Object.values(metrics).some((m) => m.status === 'WARN') ? 'WARN' : 'OK',
  };

  const labels = {
    do_rows_read: ['Durable Objects', 'SQLite rows read'],
    do_rows_written: ['Durable Objects', 'SQLite rows written'],
    do_requests: ['Durable Objects', 'requests'],
    d1_rows_read: ['D1', 'rows read'],
    d1_rows_written: ['D1', 'rows written'],
  };
  if (process.env.QUOTA_JSON === '1') {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`Cloudflare free-tier quota, UTC day ${start.slice(0, 10)} (checked ${end})`);
    const width = Math.max(...Object.keys(metrics).map((k) => labels[k].join(' ').length), 20);
    console.log(`${'Metric'.padEnd(width)}  ${'Used'.padStart(14)}  ${'Limit'.padStart(14)}  ${'Used %'.padStart(7)}  Status`);
    for (const [key, m] of Object.entries(metrics)) {
      console.log(`${labels[key].join(' ').padEnd(width)}  ${fmt(m.used).padStart(14)}  ${fmt(m.limit).padStart(14)}  ${(m.pct + '%').padStart(7)}  ${m.status}`);
    }
    console.log(`D1 queries so far today: ${fmt(result.d1_queries.read)} read, ${fmt(result.d1_queries.write)} write.`);
  }

  // GitHub Actions annotations (visible on the run and in the PR/commit checks).
  for (const [key, m] of Object.entries(metrics)) {
    if (m.status === 'ALERT') console.error(`::error title=Cloudflare quota ${labels[key].join(' ')}::${fmt(m.used)} of ${fmt(m.limit)} used today (${m.pct}%, alert at ${ALERT_PCT}%).`);
    else if (m.status === 'WARN') console.error(`::warning title=Cloudflare quota ${labels[key].join(' ')}::${fmt(m.used)} of ${fmt(m.limit)} used today (${m.pct}%, warn at ${WARN_PCT}%).`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    const { appendFileSync } = await import('node:fs');
    const lines = [
      `## Cloudflare quota check (${start.slice(0, 10)} UTC)`,
      '',
      `Overall status: **${result.status}** (warn ${WARN_PCT}%, alert ${ALERT_PCT}%)`,
      '',
      '| Service | Metric | Used | Limit | Used % | Status |',
      '| --- | --- | ---: | ---: | ---: | --- |',
      ...Object.entries(metrics).map(([key, m]) => `| ${labels[key][0]} | ${labels[key][1]} | ${fmt(m.used)} | ${fmt(m.limit)} | ${m.pct}% | ${m.status} |`),
      '',
      `D1 queries today: ${fmt(result.d1_queries.read)} read, ${fmt(result.d1_queries.write)} write.`,
      '',
    ];
    try { appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n')); } catch { /* summary is optional */ }
  }
  process.exit(result.status === 'ALERT' ? 1 : 0);
}

main().catch((error) => fail(error?.stack || String(error)));
