import { describe, expect, it } from 'vitest';
import { parseViCaption } from '../src/core/viCaption';
import { buildShop, type RosterCase } from './fixtures/captions/roster';

type Outcome = 'right' | 'duplicate' | 'wrongMerge' | 'askedNeedlessly';

// What a caption does to the shop's consignor list once the intake flow runs:
// the right consignor (or a question when the name fits several), a duplicate of
// someone already on the list, stock booked to the wrong person, or a question
// that was not needed.
function outcome(c: RosterCase, roster: ReturnType<typeof buildShop>['roster']): Outcome {
  const r = parseViCaption(c.caption, { consignors: roster });
  const e = c.expected;
  if (!r.complete) return e.kind === 'ambiguous' && r.missing.includes('consignor') ? 'right' : 'askedNeedlessly';
  if (e.kind === 'new') return r.consignorKnown ? 'wrongMerge' : 'right';
  if (!r.consignorKnown) return 'duplicate';
  if (e.kind === 'ambiguous') return 'wrongMerge';
  return r.consignorCode === e.code ? 'right' : 'wrongMerge';
}

function scoreShop(seed: number) {
  const { roster, cases } = buildShop(seed);
  const total: Record<Outcome, number> = { right: 0, duplicate: 0, wrongMerge: 0, askedNeedlessly: 0 };
  const byForm: Record<string, Record<Outcome, number>> = {};
  const misses: string[] = [];
  for (const c of cases) {
    const o = outcome(c, roster);
    total[o]++;
    (byForm[c.form] ??= { right: 0, duplicate: 0, wrongMerge: 0, askedNeedlessly: 0 })[o]++;
    if (o !== 'right' && misses.length < 10) misses.push(`${o}: ${JSON.stringify(c.caption)} (${c.form})`);
  }
  const pct = (n: number) => Math.round((1000 * n) / cases.length) / 10;
  return {
    right: pct(total.right),
    duplicate: pct(total.duplicate),
    wrongMerge: pct(total.wrongMerge),
    askedNeedlessly: pct(total.askedNeedlessly),
    byForm,
    misses,
  };
}

describe('consignor resolution against the shop roster', () => {
  for (const seed of [1, 2, 3]) {
    it(`books stock to the consignor the shop already has (seed ${seed})`, () => {
      const s = scoreShop(seed);
      if (process.env.CAPTION_BENCH)
        console.warn(
          [
            `seed ${seed}: right ${s.right}%, duplicate ${s.duplicate}%, wrong consignor ${s.wrongMerge}%, asked needlessly ${s.askedNeedlessly}%`,
            ...Object.entries(s.byForm).map(([f, o]) => `  ${f}: ${JSON.stringify(o)}`),
            ...s.misses.map((m) => `  ${m}`),
          ].join('\n'),
        );
      expect(s.right).toBeGreaterThanOrEqual(94);
      expect(s.duplicate).toBeLessThanOrEqual(5);
      expect(s.wrongMerge).toBe(0);
    });
  }
});
