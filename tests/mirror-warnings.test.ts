import { expect, it } from 'vitest';
import { mirrorPartLimitWarning } from '../viewer/mirror-warnings.js';

it('shows omitted counts and appropriate advice for configurable and maximum caps', () => {
  expect(mirrorPartLimitWarning({truncated:true,dumped:20000,totalParts:21311,scope:{maxParts:20000}}))
    .toBe('Mirror part limit reached. Showing 20,000 of 21,311 parts; 1,311 omitted. Narrow the sync scope to preview the omitted parts.');
  expect(mirrorPartLimitWarning({coverage:'truncated',dumped:800,totalParts:1000,scope:{maxParts:800}}))
    .toContain('Raise Maximum parts in Options');
});

it('clears complete/missing snapshots and does not mistake bounds for omitted parts', () => {
  for (const dump of [null, {coverage:'complete',dumped:20000,totalParts:20000}, {coverage:'missing'}, {lod:'bbox',truncated:true,dumped:1,totalParts:20000}]) {
    expect(mirrorPartLimitWarning(dump)).toBe('');
  }
});
