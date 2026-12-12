import { describe, expect, it } from 'vitest';
import { foldVi, parseViCaption } from '../src/core/viCaption';
import { sanitizeVND } from '../src/core/sanitizeVND';
import { toCategoryCode } from '../src/core/categoryMap';
import { buildCaptionCorpus, type CaptionCase } from './fixtures/captions/corpus';

type Fields = CaptionCase['expected'];
type Outcome = 'right' | 'wrong' | 'asked';

// The reader this PR replaces: split on ", " or " - " into exactly four fields
// (consignor, category, intake, sale); anything else went to the LLM.
function legacyParse(caption: string): Fields | null {
  try {
    const parts = caption
      .trim()
      .split(/\s+-\s+|,\s+/)
      .map((x) => x.trim())
      .filter(Boolean);
    if (parts.length < 4) return null;
    const [c, cat, i, s] = parts;
    return {
      consignorCode: c.toUpperCase(),
      categoryCode: toCategoryCode(cat),
      intakePriceVnd: sanitizeVND(i),
      salePriceVnd: sanitizeVND(s),
    };
  } catch {
    return null;
  }
}

function newParse(caption: string): Fields | null {
  const r = parseViCaption(caption);
  if (!r.complete) return null;
  return {
    consignorCode: r.consignorCode!,
    categoryCode: r.categoryCode!,
    intakePriceVnd: r.intakePriceVnd!,
    salePriceVnd: r.salePriceVnd!,
  };
}

function score(cases: CaptionCase[], parse: (c: string) => Fields | null) {
  const out: Record<Outcome, number> = { right: 0, wrong: 0, asked: 0 };
  const misses: string[] = [];
  for (const c of cases) {
    const got = parse(c.caption);
    // Consignor codes are compared without case, tone marks or separators, so the
    // old reader is not penalised for writing "MINH THU" instead of "MINH_THU".
    const key = (f: Fields) =>
      JSON.stringify({ ...f, consignorCode: foldVi(f.consignorCode).replace(/[^a-z0-9]/g, '') });
    const outcome: Outcome = !got ? 'asked' : key(got) === key(c.expected) ? 'right' : 'wrong';
    out[outcome]++;
    if (outcome === 'wrong' && misses.length < 8) misses.push(`${JSON.stringify(c.caption)} -> ${JSON.stringify(got)}`);
  }
  const pct = (n: number) => Math.round((1000 * n) / cases.length) / 10;
  return { right: pct(out.right), wrong: pct(out.wrong), asked: pct(out.asked), misses };
}

describe('caption reader benchmark', () => {
  for (const seed of [1, 2, 3]) {
    it(`reads free-text captions without the LLM (seed ${seed})`, () => {
      const cases = buildCaptionCorpus(seed);
      const legacy = score(cases, legacyParse);
      const reader = score(cases, newParse);
      if (process.env.CAPTION_BENCH)
        console.warn(
          [
            `seed ${seed}, ${cases.length} captions`,
            '| Reader | Read right | Read wrong | Needed the LLM or a question |',
            '|---|---|---|---|',
            `| Split into 4 fields (before) | ${legacy.right}% | ${legacy.wrong}% | ${legacy.asked}% |`,
            `| Vietnamese reader (after) | ${reader.right}% | ${reader.wrong}% | ${reader.asked}% |`,
            ...reader.misses.map((m) => `  wrong: ${m}`),
          ].join('\n'),
        );
      expect(reader.right).toBeGreaterThanOrEqual(95);
      expect(reader.wrong).toBeLessThanOrEqual(3);
      expect(reader.right - legacy.right).toBeGreaterThanOrEqual(40);
    });
  }
});
