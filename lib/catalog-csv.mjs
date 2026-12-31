function csvEscape(val) {
  if (val == null) return '';
  const s = String(val);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function buildCatalogCsv(items) {
  const header = ['repo', 'format', 'quant', 'license', 'sizeBytes', 'seeders', 'leechers', 'reportedSeeds', 'sites', 'gated', 'sourceUrl', 'infohash', 'magnet', 'checkedAt'];
  const lines = [header.join(',')];
  for (const item of items) {
    const gated = Boolean((item.sites || []).some(s => s.gated) || (item.packs || []).some(p => (p.sites || []).some(s => s.gated)));
    const sourceUrl = (item.sites || []).find(s => s.url)?.url || (item.repo ? `https://pirateface.co/${item.repo}` : '');
    const siteNames = [...new Set((item.sites || []).map(s => s.site).filter(Boolean))].join('|');
    const row = [
      item.repo || '',
      item.format || '',
      item.quant || '',
      item.license || '',
      item.sizeBytes ?? '',
      item.seeders ?? '',
      item.leechers ?? '',
      item.reportedSeeds ?? '',
      siteNames,
      gated ? 'true' : 'false',
      sourceUrl,
      gated ? '' : (item.hash || ''),
      gated ? '' : (item.magnet || ''),
      item.checked ? new Date(item.checked).toISOString() : '',
    ];
    lines.push(row.map(csvEscape).join(','));
  }
  return lines.join('\n') + '\n';
}
