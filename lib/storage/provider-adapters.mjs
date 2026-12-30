// Provider integration descriptors (offline stubs only — zero vendor SDK imports).
// These contracts are used when wiring live provider targets without touching core logic.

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
    name: 'Cloudflare Pages + Workers + D1/R2 (Trial Candidate #1)',
    editionStore: 'R2 bucket or Pages static assets (editions/<id>/ + current.json)',
    mutableStore: 'Cloudflare D1 (SQLite-compatible schema matching LocalMutableStore)',
    scheduler: 'Cloudflare Cron Trigger -> Pages Build Hook (20-min build limit) or Worker queue',
    vendorRuntimeImports: ['wrangler / Workers runtime (adapter layer only)'],
    externalDependencies: ['Cloudflare account', 'GitLab release project or direct Pages upload'],
    status: 'pending_live_trial',
  },
  netlify_free: {
    name: 'Netlify Free + Scheduled/Background Functions + Blobs (Trial Candidate #2 for .xyz)',
    editionStore: 'Netlify Blobs or versioned static deploy',
    mutableStore: 'Netlify Blobs / external SQLite-compatible store',
    scheduler: 'Netlify Scheduled Function -> Background Function (15-min limit)',
    vendorRuntimeImports: ['@netlify/blobs (adapter layer only)'],
    externalDependencies: ['Netlify account (monitor 300 credits/mo hard limit)'],
    status: 'pending_live_trial',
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
