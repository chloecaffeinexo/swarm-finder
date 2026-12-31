// Provider integration descriptors (offline stubs only — zero vendor SDK imports).
// Codex uses these contracts when wiring live provider targets without touching core logic.

export const PROVIDER_ADAPTERS = Object.freeze({
  linux_local: {
    name: 'Ordinary Linux Server (Local Filesystem + SQLite + systemd/cron)',
    editionStore: 'lib/storage/local-edition-store.mjs',
    mutableStore: 'lib/storage/local-mutable-store.mjs',
    scheduler: 'systemd timer or cron running tools/daily-collection.mjs --live --root <private-dir> --store <edition-store>',
    vendorRuntimeImports: [],
    externalDependencies: ['Upstream model torrent sources only'],
    status: 'implemented_and_tested_offline',
  },
  cloudflare_pages_workers: {
    name: 'Cloudflare Pages + Workers + D1 (Trial Candidate #1)',
    editionStore: 'Cloudflare Pages static files; private verified editions and collection state in a separate D1 database',
    mutableStore: 'Cloudflare D1 visitor database',
    scheduler: 'deploy/cloudflare/scheduler.mjs -> Cloudflare Pages Deploy Hook -> tools/build-cloudflare.mjs',
    vendorRuntimeImports: [],
    externalDependencies: ['Cloudflare account', 'GitLab release project or direct Pages upload'],
    status: 'implemented_and_tested_offline_live_trial_pending',
  },
  netlify_free: {
    name: 'Netlify Free + Scheduled/Background Functions + Blobs (Trial Candidate #2 for .xyz)',
    editionStore: 'lib/hosting/remote-daily.mjs (Netlify Blobs, separate edition and private state stores)',
    mutableStore: 'Netlify Blobs with conditional writes to a separate visitor-state store',
    scheduler: 'Netlify Scheduled Function -> Background Function (15-min limit)',
    vendorRuntimeImports: ['@netlify/blobs (adapter layer only)'],
    externalDependencies: ['Netlify account (monitor 300 credits/mo hard limit)'],
    status: 'implemented_and_tested_offline_live_trial_pending',
  },
  vercel_legacy: {
    name: 'Vercel (Legacy Transitional Host — Pro expires 28 Jan 2027)',
    editionStore: 'Vercel Build Output API / Runtime Cache (legacy endpoints/*)',
    mutableStore: '@vercel/functions Runtime Cache (legacy)',
    scheduler: '@vercel/schedules daily cron (legacy)',
    vendorRuntimeImports: ['@vercel/functions', '@vercel/schedules'],
    externalDependencies: ['Vercel account'],
    status: 'isolated_legacy_adapter',
  },
});
