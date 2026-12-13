// Seeded shop rosters and intake captions that name a consignor the shop may
// already have, the way staff do: full name, name without tone marks, "chị" +
// given name, a typo, a code, or someone new. Used by tests/consignorBench.test.ts.
//
// Synthetic and written together with the resolver, so the numbers it gives are a
// regression net, not accuracy on a real shop's captions.

import type { KnownConsignor } from '../../../src/core/viCaption';

export type Expected = { kind: 'existing'; code: string } | { kind: 'ambiguous'; codes: string[] } | { kind: 'new' };

export interface RosterCase {
  caption: string;
  form: string;
  expected: Expected;
}

export interface Shop {
  roster: KnownConsignor[];
  cases: RosterCase[];
}

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FAMILY = ['Nguyễn', 'Trần', 'Lê', 'Phạm', 'Hoàng', 'Vũ', 'Đặng', 'Bùi', 'Đỗ', 'Ngô', 'Dương', 'Lý'];
const MIDDLE = ['Thị', 'Thị', 'Thị', 'Ngọc', 'Minh', 'Thu', 'Hoài', 'Bảo', 'Thanh', 'Kim'];
const GIVEN = [
  'Mai',
  'Lan',
  'Trang',
  'Hồng',
  'Thảo',
  'Hằng',
  'Linh',
  'Quỳnh',
  'Hương',
  'Dung',
  'Yến',
  'Nhung',
  'Vân',
  'Phương',
  'Thư',
  'Hạnh',
  'Loan',
  'Tuyết',
  'Châu',
  'Diệp',
];
const NEW_GIVEN = ['Xuân', 'Oanh', 'Huyền', 'Duyên', 'Ly', 'Giang'];
const HONORIFIC = ['chị', 'c', 'cô', 'em', 'Chị', 'bà'];
const ITEMS = [
  'nhẫn bạc',
  'dây chuyền vàng 18k',
  'bông tai đá',
  'vòng tay',
  'lắc tay bạc',
  'kiềng',
  'hoa tai ngọc trai',
];
const PRICES = [120, 150, 200, 250, 350, 450, 500, 690, 800, 1200, 1500, 2300];

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D');

// One letter changed, dropped or doubled in the longest word of a full name.
function typo(name: string, r: () => number) {
  const words = fold(name).split(' ');
  const i = words.reduce((best, w, k) => (w.length > words[best].length ? k : best), 0);
  const w = words[i];
  const at = 1 + Math.floor(r() * (w.length - 1));
  const kind = Math.floor(r() * 3);
  words[i] =
    kind === 0
      ? w.slice(0, at) + w.slice(at + 1)
      : kind === 1
        ? w.slice(0, at) + w[at - 1] + w.slice(at)
        : w.slice(0, at - 1) + 'aeiou'[Math.floor(r() * 5)] + w.slice(at);
  return words.join(' ');
}

export function buildShop(seed: number, rosterSize = 15, size = 200): Shop {
  const r = rng(seed);
  const pick = <T>(xs: T[]) => xs[Math.floor(r() * xs.length)];
  const roster: KnownConsignor[] = [];
  const names = new Set<string>();
  while (roster.length < rosterSize) {
    const name = `${pick(FAMILY)} ${pick(MIDDLE)} ${pick(GIVEN)}`;
    if (names.has(name)) continue;
    names.add(name);
    roster.push({ code: `KS${String(roster.length + 1).padStart(2, '0')}`, name });
  }
  const given = (n: string) => n.split(' ').at(-1)!;
  const byGiven = (g: string) => roster.filter((k) => fold(given(k.name!)).toLowerCase() === fold(g).toLowerCase());

  const cases: RosterCase[] = [];
  for (let n = 0; n < size; n++) {
    const k = pick(roster);
    const form = pick([
      'full name',
      'no tone marks',
      'honorific + given name',
      'given name alone',
      'typo in full name',
      'code',
      'new person',
      'new person, same given name',
    ]);
    let ref: string;
    let expected: Expected;
    switch (form) {
      case 'full name':
        ref = k.name!;
        expected = { kind: 'existing', code: k.code };
        break;
      case 'no tone marks':
        ref = fold(k.name!).toLowerCase();
        expected = { kind: 'existing', code: k.code };
        break;
      case 'honorific + given name':
      case 'given name alone': {
        const g = given(k.name!);
        ref = form === 'given name alone' ? g : `${pick(HONORIFIC)} ${r() < 0.3 ? fold(g).toLowerCase() : g}`;
        const same = byGiven(g);
        expected =
          same.length === 1
            ? { kind: 'existing', code: k.code }
            : { kind: 'ambiguous', codes: same.map((s) => s.code) };
        break;
      }
      case 'typo in full name':
        ref = typo(k.name!, r);
        expected = { kind: 'existing', code: k.code };
        break;
      case 'code':
        ref = r() < 0.5 ? k.code : k.code.toLowerCase();
        expected = { kind: 'existing', code: k.code };
        break;
      case 'new person':
        ref = `${pick(HONORIFIC)} ${pick(NEW_GIVEN)}`;
        expected = { kind: 'new' };
        break;
      default: {
        // Someone new who shares a given name with a consignor on the roster.
        const g = given(k.name!);
        let full: string;
        do full = `${pick(FAMILY)} ${pick(MIDDLE)} ${g}`;
        while (names.has(full));
        ref = full;
        expected = { kind: 'new' };
      }
    }
    const item = pick(ITEMS);
    const i = Math.floor(r() * (PRICES.length - 1));
    const intake = `${PRICES[i]}k`;
    const sale = `${PRICES[i + 1 + Math.floor(r() * (PRICES.length - 1 - i))]}k`;
    const caption = pick([
      `${ref} gửi ${item}, nhập ${intake} bán ${sale}`,
      `${ref}, ${item}, ${intake}, ${sale}`,
      `Hàng của ${ref}: ${item} vốn ${intake} bán ${sale}`,
    ]);
    cases.push({ caption, form, expected });
  }
  return { roster, cases };
}
