// Seeded generator of intake captions with known answers, written the way shop
// staff type on Telegram. Used by tests/captionBench.test.ts.
//
// Every caption carries a complete answer, so a reader that returns a wrong value
// (or asks when it did not need to) is scored as a miss.

import { consignorCodeFromName } from '../../../src/core/viCaption';

export interface CaptionCase {
  caption: string;
  style: string;
  expected: { consignorCode: string; categoryCode: string; intakePriceVnd: number; salePriceVnd: number };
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

const CATEGORIES: Record<string, string[]> = {
  RING: ['nhẫn', 'Nhẫn', 'nhan', 'ring', 'nhẫn cưới', 'NHẪN'],
  NECKLACE: ['dây chuyền', 'Dây chuyền', 'day chuyen', 'dc', 'kiềng', 'vòng cổ', 'necklace', 'mặt dây chuyền'],
  BRACELET: ['vòng tay', 'Vòng tay', 'vong tay', 'lắc tay', 'lac tay', 'vt', 'bracelet', 'lắc'],
  EARRING: ['bông tai', 'Bông tai', 'bong tai', 'hoa tai', 'khuyên tai', 'ht', 'earring', 'khuyen'],
  BROOCH: ['trâm cài', 'tram cai', 'ghim cài áo', 'brooch', 'cài áo'],
};
const TYPOS: Record<string, string[]> = {
  NECKLACE: ['necklce', 'neckalce', 'day chuyn'],
  BRACELET: ['bracelt', 'braclet'],
  EARRING: ['earing', 'earrng'],
  BROOCH: ['broch', 'brooh'],
};
const DESCRIPTORS = ['', '', '', 'bạc', 'vàng 18k', 'đá', 'ngọc trai', 'bạc s925', 'vàng trắng', 'mạ vàng', 'nữ'];

const CODES = ['ks01', 'ks_mai', 'KS07', 'ks12', 'kg03', 'KS_LAN', 'ncc-2'];
const NAMES = [
  'Mai',
  'Lan',
  'Trang',
  'Hồng',
  'Minh Thu',
  'Phương Anh',
  'Thảo',
  'Hằng',
  'Tuấn',
  'Nam',
  'Ngọc',
  'Linh',
  'Hà My',
  'Quỳnh',
];
const NAMES_PLAIN = ['mai', 'lan', 'thao', 'hang', 'tuan', 'linh'];
const HONORIFICS = ['chị', 'c', 'cô', 'anh', 'a', 'em'];
const SHOPS = ['Bông', 'ABC', 'Mộc', 'Lily'];

const PRICES = [
  80, 120, 150, 180, 200, 250, 300, 350, 400, 450, 500, 600, 690, 750, 800, 950, 1200, 1500, 1800, 2000, 2500, 3200,
  4000, 5500,
];

function money(vnd: number, r: () => number, allowBare: boolean): string {
  const k = vnd / 1000;
  const forms: string[] = [`${k}k`, `${k}K`, vnd.toLocaleString('de-DE'), `${vnd.toLocaleString('en-US')}đ`, `${vnd}`];
  if (k < 1000) forms.push(`${k} nghìn`, `${vnd.toLocaleString('de-DE')}đ`);
  if (vnd >= 1_000_000) {
    const tr = vnd / 1_000_000;
    const whole = Math.floor(tr);
    const rest = Math.round((tr - whole) * 10);
    forms.push(`${tr}tr`, `${String(tr).replace('.', ',')} triệu`);
    if (rest) forms.push(`${whole}tr${rest}`, `${whole} triệu ${rest}`);
    else forms.push(`${whole} triệu`, `${whole} củ`);
  }
  if (allowBare && k < 1000) forms.push(`${k}`);
  return forms[Math.floor(r() * forms.length)];
}

export function buildCaptionCorpus(seed: number, size = 400): CaptionCase[] {
  const r = rng(seed);
  const pick = <T>(xs: T[]) => xs[Math.floor(r() * xs.length)];
  const cases: CaptionCase[] = [];

  for (let n = 0; n < size; n++) {
    const categoryCode = pick(Object.keys(CATEGORIES));
    const typo = r() < 0.08 && TYPOS[categoryCode];
    const catWord = typo ? pick(TYPOS[categoryCode]) : pick(CATEGORIES[categoryCode]);
    const descriptor = pick(DESCRIPTORS);
    const item = descriptor ? `${catWord} ${descriptor}` : catWord;

    // Consignor in one of four shapes.
    let consignorText: string;
    let consignorBare: string; // for formats where the consignor is its own field
    let consignorCode: string;
    const shape = r();
    if (shape < 0.25) {
      const code = pick(CODES);
      consignorText = code;
      consignorBare = code;
      consignorCode = code.toUpperCase();
    } else if (shape < 0.55) {
      const name = pick(NAMES);
      consignorText = `${pick(HONORIFICS)} ${name}`;
      consignorBare = name;
      consignorCode = consignorCodeFromName(name);
    } else if (shape < 0.65) {
      const shop = pick(SHOPS);
      consignorText = `shop ${shop}`;
      consignorBare = consignorText;
      consignorCode = consignorCodeFromName(`Shop ${shop}`);
    } else if (shape < 0.75) {
      const name = pick(NAMES_PLAIN);
      consignorText = `c ${name}`;
      consignorBare = consignorText;
      consignorCode = consignorCodeFromName(name);
    } else {
      const name = pick(NAMES);
      consignorText = name;
      consignorBare = name;
      consignorCode = consignorCodeFromName(name);
    }

    let i = Math.floor(r() * (PRICES.length - 1));
    let j = i + 1 + Math.floor(r() * Math.min(5, PRICES.length - 1 - i));
    if (j >= PRICES.length) j = PRICES.length - 1;
    if (i === j) i--;
    const intake = PRICES[i] * 1000;
    const sale = PRICES[j] * 1000;
    const qty = r() < 0.3 ? pick([' , 2 cái', ', sl 3', ' x2', ', 5 cái', ' - 1']) : '';

    const style = pick([
      'legacy-comma',
      'legacy-dash',
      'prd-order',
      'sentence',
      'cue-reversed',
      'pair',
      'multiline',
      'loose',
    ]);
    const iTxt = money(intake, r, false);
    const sTxt = money(sale, r, false);
    let caption: string;
    switch (style) {
      case 'legacy-comma':
        caption = `${consignorBare}, ${item}, ${iTxt}, ${sTxt}`;
        break;
      case 'legacy-dash':
        caption = `${consignorBare} - ${item} - ${iTxt} - ${sTxt}`;
        break;
      case 'prd-order':
        caption = `${item}, ${consignorBare}, ${iTxt}, ${sTxt}`;
        break;
      case 'sentence':
        caption = `${consignorText} gửi ${item}, ${pick(['nhập', 'vốn', 'giá nhập', 'trả chủ'])} ${iTxt} ${pick(['bán', 'giá bán', 'niêm yết'])} ${sTxt}`;
        break;
      case 'cue-reversed':
        caption = `${item} - ${consignorBare} - ${pick(['giá bán', 'bán'])} ${sTxt} - ${pick(['vốn', 'nhập'])} ${iTxt}`;
        break;
      case 'pair': {
        const bare = r() < 0.4 && sale < 1_000_000;
        const a = bare ? String(intake / 1000) : iTxt;
        const b = bare ? String(sale / 1000) : sTxt;
        caption = `${item} ${consignorText} ${a}${pick(['/', ' -> ', ' → ', '/'])}${b}`;
        break;
      }
      case 'multiline':
        caption = `${item}\nKG: ${consignorBare}\nnhập ${iTxt}\nbán ${sTxt}`;
        break;
      default:
        caption = `${consignorText} ${item} ${iTxt} ${sTxt}`;
    }
    caption += qty;
    if (r() < 0.1) caption = `💍 ${caption} ✨`;
    cases.push({
      caption,
      style,
      expected: { consignorCode, categoryCode, intakePriceVnd: intake, salePriceVnd: sale },
    });
  }
  return cases;
}
