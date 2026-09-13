export function mirrorPartLimitWarning(dump) {
  if (!dump || dump.lod === 'bbox' || !(dump.truncated || dump.coverage === 'truncated')) return '';
  const shown = Number(dump.dumped ?? dump.parts?.length);
  const total = Number(dump.totalParts);
  const counts = Number.isFinite(shown) && Number.isFinite(total) && total > shown
    ? `Showing ${shown.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} parts; ${(total - shown).toLocaleString('en-US')} omitted.`
    : 'Some parts are omitted from this preview.';
  const advice = Number(dump.scope?.maxParts) >= 20000
    ? 'Narrow the sync scope to preview the omitted parts.'
    : 'Raise Maximum parts in Options or narrow the sync scope.';
  return `Mirror part limit reached. ${counts} ${advice}`;
}
