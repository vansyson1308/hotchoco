// Deterministic reader for Vietnamese free-text intake captions.
//
// Staff type captions the way they talk: "Chị Mai gửi nhẫn bạc, nhập 350k bán 1tr2",
// "dc vàng 18k - Minh Thu - 1.2tr - 2 cái", "ks01 lac tay 350/500". This module finds
// the consignor, category, intake price, sale price and quantity without a model,
// says how sure it is, and writes the one question to ask when a field is missing.
//
// It has no imports on purpose: tools/sync_n8n_caption_parser.mjs copies it into the
// n8n intake workflow so the bot and the TypeScript core run the same code.

export type CaptionField = 'consignor' | 'category' | 'intakePrice' | 'salePrice';

export interface KnownConsignor {
  code: string;
  name?: string;
}

export interface CaptionDefaults {
  consignorCode?: string;
  consignorName?: string;
  categoryCode?: string;
  intakePriceVnd?: number;
  salePriceVnd?: number;
}

export interface CaptionOptions {
  /** Consignors the shop already has; a caption that names one resolves to its code. */
  consignors?: KnownConsignor[];
  /** Session defaults, e.g. from "/receive Trang, Nhẫn, 350k" before an album. */
  defaults?: CaptionDefaults;
}

export interface CaptionReading {
  consignorCode?: string;
  consignorName?: string;
  consignorKnown: boolean;
  /** Consignors on the shop's list that the caption's name fits equally well; the reader asks which one. */
  consignorCandidates?: KnownConsignor[];
  categoryCode?: string;
  itemName?: string;
  intakePriceVnd?: number;
  salePriceVnd?: number;
  quantity: number;
  missing: CaptionField[];
  warnings: string[];
  /** 0..1, lowered by every guess the reader had to make. */
  confidence: number;
  complete: boolean;
  /** Vietnamese message for the staff member when the caption is incomplete. */
  question?: string;
}

interface Span {
  start: number;
  end: number;
}

interface MoneySpan extends Span {
  value: number;
  role?: 'intake' | 'sale';
  strongCue: boolean;
  bareThousands: boolean;
}

const LETTER = '\\p{L}';

// --- Folding: lower case, no tone marks, đ -> d. Keeps one char per UTF-16 unit
// so positions in the folded text are positions in the original.
export function foldVi(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    let f = ch.normalize('NFD').replace(/[̀-ͯ]/g, '');
    if (f === 'đ' || f === 'Đ') f = 'd';
    f = f.toLowerCase();
    out += f.length === 1 ? f : ch.length === 1 ? ch : '?';
  }
  return out;
}

// --- Money ---------------------------------------------------------------

const QTY_UNIT = '(?:cai|chiec|c|sp|mon|pcs|pc|bo|doi|cap)';
const CURRENCY_TAIL = new RegExp(`^\\s?(?:vnd|dong|d)(?![${LETTER}\\d])`, 'u');

function toNumber(raw: string): number {
  return Number.parseFloat(raw.replace(',', '.'));
}

function scaledTail(tail: string, unit: number): number {
  // "1tr2" -> 200k, "1tr25" -> 250k, "1tr250" -> 250k
  return Number.parseInt(tail, 10) * (unit / 10 ** tail.length);
}

/** Reads one money token such as "350k", "1tr2", "1,2 triệu", "350.000đ". */
export function readMoneyVnd(token: string): number | null {
  const t = foldVi(token.trim());
  const spans = findMoney(t, new Set());
  if (spans.length !== 1) return null;
  const s = spans[0];
  const rest = (t.slice(0, s.start) + t.slice(s.end)).trim();
  return rest === '' && !s.bareThousands ? s.value : null;
}

function overlaps(a: Span, list: Span[]): boolean {
  return list.some((b) => a.start < b.end && b.start < a.end);
}

function findMoney(t: string, masked: Set<number>): MoneySpan[] {
  const found: MoneySpan[] = [];
  const push = (start: number, end: number, value: number) => {
    for (let i = start; i < end; i++) if (masked.has(i)) return;
    if (!Number.isFinite(value) || value <= 0 || !Number.isSafeInteger(Math.round(value))) return;
    const span = { start, end, value: Math.round(value), strongCue: false, bareThousands: false };
    if (overlaps(span, found)) return;
    const cur = CURRENCY_TAIL.exec(t.slice(end));
    if (cur) span.end += cur[0].length;
    found.push(span);
  };

  // 1tr2, 1.2tr, 1,2 triệu, 2 củ, 1 triệu 2
  const million = new RegExp(`(?<![\\d.,])(\\d+(?:[.,]\\d+)?)\\s?(tr|trieu|cu)(\\s?\\d{1,3})?(?![${LETTER}\\d])`, 'gu');
  for (let m = million.exec(t); m; m = million.exec(t)) {
    let end = m.index + m[0].length;
    let value = toNumber(m[1]) * 1_000_000;
    const tail = m[3];
    if (tail) {
      const after = t.slice(end);
      const isQty = new RegExp(`^\\s?${QTY_UNIT}(?![${LETTER}])`, 'u').test(after);
      // "2 củ 4 củ", "4 triệu 5,5 triệu": the tail starts the next amount.
      const nextAmount = /^(?:[.,]\d|\s?(?:tr|trieu|cu|k|nghin|ngan)(?![\p{L}]))/u.test(after);
      if (isQty || nextAmount || /[.,]/.test(m[1])) {
        end -= tail.length;
        million.lastIndex = end;
      } else {
        value = Number.parseInt(m[1], 10) * 1_000_000 + scaledTail(tail.trim(), 1_000_000);
      }
    }
    push(m.index, end, value);
  }

  // 350k, 350 nghìn, 3 lít (slang for 100k)
  const thousand = new RegExp(`(?<![\\d.,])(\\d+(?:[.,]\\d+)?)\\s?(k|nghin|ngan|ng|lit)(?![${LETTER}\\d])`, 'gu');
  for (const m of t.matchAll(thousand)) {
    push(m.index, m.index + m[0].length, toNumber(m[1]) * (m[2] === 'lit' ? 100_000 : 1_000));
  }

  // 350.000, 1,200,000, 350 000
  const grouped = /(?<![\d.,\p{L}])\d{1,3}([., ])\d{3}(?:\1\d{3})*(?![\d]|[.,]\d)/gu;
  for (const m of t.matchAll(grouped)) {
    push(m.index, m.index + m[0].length, Number.parseInt(m[0].replace(/[., ]/g, ''), 10));
  }

  // 350000 (not a phone number)
  for (const m of t.matchAll(/(?<![\d.,\p{L}])\d{4,}(?![\d]|[.,]\d)/gu)) {
    if (m[0].startsWith('0') && m[0].length >= 9) continue;
    push(m.index, m.index + m[0].length, Number.parseInt(m[0], 10));
  }

  return found.sort((a, b) => a.start - b.start);
}

// --- Cue words -------------------------------------------------------------

const INTAKE_CUE =
  /(?:^|[^\p{L}])(?:gia\s)?(?:nhap|von|goc|tra(?:\s(?:chu|khach|ks|kg|nguoi gui))?|ky gui|cost|in)\s*[:=]?\s*$/u;
const SALE_CUE = /(?:^|[^\p{L}])(?:gia\s)?(?:ban(?:\s(?:ra|le))?|niem yet|sale|out|gia)\s*[:=]?\s*$/u;
const PAIR_JOINER = /^\s*(?:\/|->|=>|→|~|>)\s*$/;

function cueBefore(t: string, from: number, to: number): 'intake' | 'sale' | undefined {
  let window = t.slice(Math.max(from, to - 24), to);
  const cut = Math.max(
    window.lastIndexOf(','),
    window.lastIndexOf(';'),
    window.lastIndexOf('|'),
    window.lastIndexOf('\n'),
  );
  if (cut >= 0) window = window.slice(cut + 1);
  if (INTAKE_CUE.test(window)) return 'intake';
  if (SALE_CUE.test(window)) return 'sale';
  return undefined;
}

// --- Categories ------------------------------------------------------------

const CATEGORY_WORDS: Array<[string, string]> = [
  ['mat day chuyen', 'NECKLACE'],
  ['day chuyen', 'NECKLACE'],
  ['day co', 'NECKLACE'],
  ['vong co', 'NECKLACE'],
  ['kieng', 'NECKLACE'],
  ['necklace', 'NECKLACE'],
  ['pendant', 'NECKLACE'],
  ['chain', 'NECKLACE'],
  ['dc', 'NECKLACE'],
  ['nhan', 'RING'],
  ['ring', 'RING'],
  ['vong tay', 'BRACELET'],
  ['lac tay', 'BRACELET'],
  ['lac', 'BRACELET'],
  ['vong', 'BRACELET'],
  ['bracelet', 'BRACELET'],
  ['bangle', 'BRACELET'],
  ['vt', 'BRACELET'],
  ['bong tai', 'EARRING'],
  ['hoa tai', 'EARRING'],
  ['khuyen tai', 'EARRING'],
  ['khuyen', 'EARRING'],
  ['earrings', 'EARRING'],
  ['earring', 'EARRING'],
  ['ht', 'EARRING'],
  ['bt', 'EARRING'],
  ['tram cai', 'BROOCH'],
  ['ghim cai ao', 'BROOCH'],
  ['ghim cai', 'BROOCH'],
  ['cai ao', 'BROOCH'],
  ['tram', 'BROOCH'],
  ['brooch', 'BROOCH'],
  ['lac chan', 'OTHER'],
  ['kep toc', 'OTHER'],
  ['dong ho', 'OTHER'],
  ['khac', 'OTHER'],
  ['other', 'OTHER'],
].sort((a, b) => b[0].length - a[0].length) as Array<[string, string]>;

const FUZZY_WORDS = CATEGORY_WORDS.filter(([w]) => w.length >= 5);

function editDistanceAtMostOne(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (a.length === b.length) {
      // substitution, or a swap of two neighbours
      if (a[i + 1] === b[j] && a[i] === b[j + 1]) {
        i += 2;
        j += 2;
        continue;
      }
      i++;
      j++;
    } else if (a.length > b.length) i++;
    else j++;
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

interface CategoryHit extends Span {
  code: string;
  fuzzy: boolean;
}

function findCategory(t: string, masked: Set<number>): CategoryHit | undefined {
  const free = (s: number, e: number) => {
    for (let i = s; i < e; i++) if (masked.has(i)) return false;
    return true;
  };
  let best: CategoryHit | undefined;
  for (const [word, code] of CATEGORY_WORDS) {
    const re = new RegExp(`(?<![${LETTER}\\d_])${word}(?![${LETTER}\\d_])`, 'gu');
    for (const m of t.matchAll(re)) {
      if (!free(m.index, m.index + word.length)) continue;
      // Longest keyword first; among equals, the earliest one.
      if (
        !best ||
        word.length > best.end - best.start ||
        (word.length === best.end - best.start && m.index < best.start)
      ) {
        best = { start: m.index, end: m.index + word.length, code, fuzzy: false };
      }
    }
    if (best && best.end - best.start > word.length) break;
  }
  if (best) return best;

  // Typos: one edit away from a long keyword, on one or two words.
  const words = [...t.matchAll(new RegExp(`[${LETTER}]+`, 'gu'))]
    .map((m) => ({ text: m[0], start: m.index, end: m.index + m[0].length }))
    .filter((w) => free(w.start, w.end));
  for (let k = 0; k < words.length; k++) {
    const candidates = [{ text: words[k].text, start: words[k].start, end: words[k].end }];
    if (k + 1 < words.length) {
      candidates.unshift({
        text: `${words[k].text} ${words[k + 1].text}`,
        start: words[k].start,
        end: words[k + 1].end,
      });
    }
    for (const c of candidates) {
      if (c.text.length < 5) continue;
      const hit = FUZZY_WORDS.find(([w]) => editDistanceAtMostOne(c.text, w));
      if (hit) return { start: c.start, end: c.end, code: hit[1], fuzzy: true };
    }
  }
  return undefined;
}

// --- Consignor -------------------------------------------------------------

const HONORIFIC = /^(?:chi|c|co|anh|a|em|e|ba|ong|shop|tiem|ks|kg|ncc|nha|ban)$/;
// With tone marks typed, only the right ones make an honorific: "ảnh đẹp" is a photo, not "anh Đẹp".
const HONORIFIC_TONED = new Set(['chị', 'cô', 'anh', 'em', 'bà', 'ông', 'tiệm', 'nhà', 'bạn']);
const isHonorificWord = (w: { text: string; fold: string }) => {
  if (!HONORIFIC.test(w.fold)) return false;
  const lower = w.text.normalize('NFC').toLowerCase();
  return /^[a-z]+$/.test(lower) || HONORIFIC_TONED.has(lower);
};
const ITEM_STOP = new Set([
  'gui',
  'ky',
  'cua',
  'gia',
  'nhap',
  'ban',
  'von',
  'goc',
  'tra',
  'cho',
  'la',
  'sl',
  'x',
  'niem',
  'cost',
  'in',
  'out',
  'sale',
]);
const FILLER = new Set([
  'gui',
  'ky',
  'cua',
  'hang',
  'moi',
  've',
  'nhe',
  'nha',
  'a',
  'oi',
  'nhap',
  'ban',
  'gia',
  'von',
  'goc',
  'tra',
  'bac',
  'vang',
  'ma',
  'xi',
  'inox',
  'titan',
  'ngoc',
  'da',
  'kim',
  'cuong',
  'trai',
  'tim',
  'size',
  'sz',
  'mau',
  'cho',
  'giup',
  'em',
  'voi',
  'va',
  'la',
  'sp',
  'san',
  'pham',
  'item',
  'mon',
  'cai',
  'chiec',
  'nu',
  'nam',
  'xinh',
  'dep',
  'new',
  'sale',
  'niem',
  'yet',
  'le',
  'ra',
  'cost',
  'in',
  'out',
  'x',
  'sl',
  'so',
  'luong',
  'dong',
  'vnd',
  'chu',
  'khach',
  'nguoi',
  'cuoi',
  'cu',
  'moi',
  'k',
  'tr',
  'trieu',
  'nghin',
  'ngoai',
  'thai',
  'han',
  'y',
  'phap',
  'au',
]);
const COLOUR = new Set(['trang', 'hong', 'y', 'den', 'do', 'xanh']);
const NAME_STOP = new Set([...ITEM_STOP, 'va', 'voi', 'oi', 'nhe', 'nha', 'giup', 'k', 'tr', 'trieu', 'nghin']);
const MATERIAL = new Set(['vang', 'bac', 'da', 'ma', 'xi', 'inox', 'titan', 'cuong']);

const FIRST_NAME_STOP = new Set([...ITEM_STOP, 'va', 'voi']);

function isCapitalised(word: string): boolean {
  return word[0] !== word[0].toLowerCase();
}

const CODE_TOKEN = /(?<![\p{L}\d_])((?:ks|kg|ncc)[_-][a-z0-9]+|[a-z]{1,5}[_-]?\d{1,4})(?![\p{L}\d_])/gu;

function compactCode(s: string): string {
  return foldVi(s).replace(/[^a-z0-9]/g, '');
}

export function consignorCodeFromName(name: string): string {
  return foldVi(name)
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase();
}

function titleWords(raw: string): string {
  return raw
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + (w === w.toUpperCase() ? w.slice(1).toLowerCase() : w.slice(1)))
    .join(' ');
}

interface ConsignorHit extends Span {
  code: string;
  name?: string;
  known: boolean;
  guessed: boolean;
}

function findKnownConsignor(t: string, masked: Set<number>, known: KnownConsignor[]): ConsignorHit | undefined {
  const hits: ConsignorHit[] = [];
  for (const k of known) {
    const keys = [foldVi(k.code), k.name ? foldVi(k.name) : ''].filter((x) => x.length >= 2);
    for (const key of keys) {
      const re = new RegExp(
        `(?<![${LETTER}\\d_])${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![${LETTER}\\d_])`,
        'gu',
      );
      for (const m of t.matchAll(re)) {
        let free = true;
        for (let i = m.index; i < m.index + key.length; i++) if (masked.has(i)) free = false;
        if (free)
          hits.push({
            start: m.index,
            end: m.index + key.length,
            code: k.code,
            name: k.name,
            known: true,
            guessed: false,
          });
      }
    }
  }
  const codes = new Set(hits.map((h) => h.code));
  if (codes.size !== 1) return undefined;
  return hits.sort((a, b) => b.end - b.start - (a.end - a.start))[0];
}

function findConsignor(
  original: string,
  t: string,
  masked: Set<number>,
  category: CategoryHit | undefined,
  known: KnownConsignor[],
): ConsignorHit | undefined {
  if (known.length) {
    const hit = findKnownConsignor(t, masked, known);
    if (hit) return hit;
  }

  for (const m of t.matchAll(CODE_TOKEN)) {
    const span = { start: m.index, end: m.index + m[0].length };
    let free = true;
    for (let i = span.start; i < span.end; i++) if (masked.has(i)) free = false;
    if (!free || (category && overlaps(span, [category]))) continue;
    if (CATEGORY_WORDS.some(([w]) => w === m[0])) continue;
    const match = known.find((k) => compactCode(k.code) === compactCode(m[0]));
    const code = match ? match.code : original.slice(span.start, span.end).toUpperCase();
    return { ...span, code, name: match?.name, known: Boolean(match), guessed: false };
  }

  // Split what is left into segments and words, keeping original casing.
  const segments: Array<{
    words: Array<{ text: string; fold: string; start: number; end: number }>;
    hasCategory: boolean;
  }> = [];
  let current: (typeof segments)[number] = { words: [], hasCategory: false };
  const sep = /[,;|\n/]|\s[-–—+]\s|\s[-–—]$|^[-–—]\s/u;
  const wordRe = new RegExp(`[${LETTER}][${LETTER}\\d'.]*|[,;|\\n/]|\\s[-–—+]\\s`, 'gu');
  for (const m of original.matchAll(wordRe)) {
    if (sep.test(m[0])) {
      segments.push(current);
      current = { words: [], hasCategory: false };
      continue;
    }
    const start = m.index;
    const end = start + m[0].length;
    if (category && start < category.end && category.start < end) {
      current.hasCategory = true;
      continue;
    }
    let free = true;
    for (let i = start; i < end; i++) if (masked.has(i)) free = false;
    if (!free) continue;
    current.words.push({ text: m[0].replace(/\.$/, ''), fold: t.slice(start, end).replace(/\.$/, ''), start, end });
  }
  segments.push(current);

  // 1. Honorific + name anywhere: "chị Mai", "shop ABC", "KG: c Hằng".
  for (const seg of segments) {
    for (let i = 0; i < seg.words.length - 1; i++) {
      if (!isHonorificWord(seg.words[i])) continue;
      if (HONORIFIC.test(seg.words[i + 1].fold) && !isCapitalised(seg.words[i + 1].text)) continue;
      const name: typeof seg.words = [];
      for (let j = i + 1; j < seg.words.length && name.length < 3; j++) {
        const w = seg.words[j];
        if (w.start > (name.length ? name[name.length - 1].end : seg.words[i].end) + 2) break;
        if (name.length === 0) {
          if (FIRST_NAME_STOP.has(w.fold)) break;
        } else if (NAME_STOP.has(w.fold) || (!isCapitalised(w.text) && (FILLER.has(w.fold) || HONORIFIC.test(w.fold))))
          break;
        name.push(w);
      }
      if (name.length) {
        const display = titleWords(name.map((w) => w.text).join(' '));
        const shop = /^(?:shop|tiem)$/.test(seg.words[i].fold);
        const shown = shop ? `${titleWords(seg.words[i].text)} ${display}` : display;
        return {
          start: seg.words[i].start,
          end: name[name.length - 1].end,
          code: consignorCodeFromName(shown),
          name: shown,
          known: false,
          guessed: false,
        };
      }
    }
  }

  // 1b. "Trang gửi lắc tay": the words right before "gửi".
  for (const seg of segments) {
    const g = seg.words.findIndex((w) => w.fold === 'gui');
    if (g <= 0) continue;
    const name: typeof seg.words = [];
    for (let j = g - 1; j >= 0 && name.length < 3; j--) {
      const w = seg.words[j];
      if (w.fold === 'ky') continue;
      if (NAME_STOP.has(w.fold) || (!isCapitalised(w.text) && FILLER.has(w.fold))) break;
      name.unshift(w);
    }
    if (name.length) {
      const display = titleWords(name.map((w) => w.text).join(' '));
      return {
        start: name[0].start,
        end: name[name.length - 1].end,
        code: consignorCodeFromName(display),
        name: display,
        known: false,
        guessed: false,
      };
    }
  }

  // 1c. "Hàng của Bảo Ngọc: ...": the words right after "(hàng) của".
  for (const seg of segments) {
    const c = seg.words.findIndex((w, i) => w.fold === 'cua' && (i === 0 || seg.words[i - 1].fold === 'hang'));
    if (c < 0) continue;
    const name: typeof seg.words = [];
    for (let j = c + 1; j < seg.words.length && name.length < 3; j++) {
      const w = seg.words[j];
      if (w.start > (name.length ? name[name.length - 1].end : seg.words[c].end) + 2) break;
      if (NAME_STOP.has(w.fold) || (!isCapitalised(w.text) && FILLER.has(w.fold))) break;
      name.push(w);
    }
    if (name.length) {
      const display = titleWords(name.map((w) => w.text).join(' '));
      return {
        start: name[0].start,
        end: name[name.length - 1].end,
        code: consignorCodeFromName(display),
        name: display,
        known: false,
        guessed: false,
      };
    }
  }

  // 2. A segment with no category whose words are not filler: "Minh Thu".
  const wordAround = (pos: number, dir: -1 | 1) => {
    const m = dir < 0 ? /([\p{L}]+)[^\p{L}]*$/u.exec(t.slice(0, pos)) : /^[^\p{L}]*([\p{L}]+)/u.exec(t.slice(pos));
    return m ? m[1] : '';
  };
  // "vàng trắng", "ngọc trai", "bạc" describe the item, even when capitalised.
  const isDescriptor = (w: { fold: string; start: number; end: number }) =>
    MATERIAL.has(w.fold) ||
    (COLOUR.has(w.fold) && MATERIAL.has(wordAround(w.start, -1))) ||
    (w.fold === 'ngoc' && wordAround(w.end, 1) === 'trai') ||
    w.fold === 'trai';
  const pick = (seg: (typeof segments)[number]) => {
    const words = seg.words.filter(
      (w) =>
        !NAME_STOP.has(w.fold) &&
        !isDescriptor(w) &&
        ((!FILLER.has(w.fold) && !HONORIFIC.test(w.fold)) || isCapitalised(w.text)),
    );
    return words.length >= 1 && words.length <= 4 ? words : undefined;
  };
  for (const preferNoCategory of [true, false]) {
    for (const seg of segments) {
      if (preferNoCategory === seg.hasCategory) continue;
      const words = pick(seg);
      if (!words) continue;
      const display = titleWords(words.map((w) => w.text).join(' '));
      return {
        start: words[0].start,
        end: words[words.length - 1].end,
        code: consignorCodeFromName(display),
        name: display,
        known: false,
        guessed: true,
      };
    }
  }
  return undefined;
}

// --- Main ------------------------------------------------------------------

// A name the reader found that is not written exactly as on the shop's list may
// still be someone the shop has: "chị Mai" for Nguyễn Thị Mai, "Nguyn Thi Hong"
// for Nguyễn Thị Hồng. Booking it as a new consignor splits that person's stock
// and payouts in two, so the name is checked against the list first.
//   - the same words, ignoring tone marks and case;
//   - the last one or two words of a longer name (the given name, or middle and
//     given name), since staff call people by their given name;
//   - a full name of two or more words with one letter wrong, dropped or doubled
//     in one word of four letters or more (short words like Lê/Lý, Thu/Thi are
//     different names, not typos).
// A name that fits several consignors equally is not guessed: the reader asks.
interface RosterMatch {
  hit?: KnownConsignor;
  how?: 'same' | 'given name' | 'typo';
  candidates?: KnownConsignor[];
}

function nameWords(name: string): string[] {
  return foldVi(name)
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
}

function matchRoster(name: string, known: KnownConsignor[]): RosterMatch {
  const words = nameWords(name);
  if (words.length === 0 || words.join('').length < 2) return {};
  const tiers: Array<{ how: RosterMatch['how']; list: KnownConsignor[] }> = [
    { how: 'same', list: [] },
    { how: 'given name', list: [] },
    { how: 'typo', list: [] },
  ];
  for (const k of known) {
    if (!k.name) continue;
    const kw = nameWords(k.name);
    if (kw.join(' ') === words.join(' ')) {
      tiers[0].list.push(k);
      continue;
    }
    if (words.length <= 2 && words.length < kw.length && kw.slice(-words.length).join(' ') === words.join(' ')) {
      tiers[1].list.push(k);
      continue;
    }
    if (words.length >= 2 && kw.length === words.length) {
      const diff = words.map((w, i) => (w === kw[i] ? 0 : 1)).reduce((a: number, b: number) => a + b, 0);
      const i = words.findIndex((w, j) => w !== kw[j]);
      if (diff === 1 && words[i].length >= 4 && kw[i].length >= 4 && editDistanceAtMostOne(words[i], kw[i]))
        tiers[2].list.push(k);
    }
  }
  for (const tier of tiers) {
    if (tier.list.length === 1) return { hit: tier.list[0], how: tier.how };
    if (tier.list.length > 1) return { candidates: tier.list };
  }
  return {};
}

const FIELD_LABEL: Record<CaptionField, string> = {
  consignor: 'nhà ký gửi',
  category: 'danh mục',
  intakePrice: 'giá nhập',
  salePrice: 'giá bán',
};

function mask(set: Set<number>, s: Span) {
  for (let i = s.start; i < s.end; i++) set.add(i);
}

export function parseViCaption(caption: string, options: CaptionOptions = {}): CaptionReading {
  const original = (caption ?? '').normalize('NFC');
  const t = foldVi(original);
  const masked = new Set<number>();
  const warnings: string[] = [];
  let confidence = 1;

  // Gold purity ("vàng 18k", "18k gold") is not a price.
  const purity: Span[] = [];
  for (const m of t.matchAll(
    /(?:vang(?:\s(?:trang|hong|y))?|gold|au|bach kim)\s?\d{1,2}\s?k(?![\p{L}\d])|(?<![\d.,])\d{1,2}\s?k\s?(?:gold|vang)(?![\p{L}])/gu,
  )) {
    purity.push({ start: m.index, end: m.index + m[0].length });
  }
  // Silver purity "bạc 925", "s925".
  for (const m of t.matchAll(/(?:bac\s?|s)9[0-9]{2}(?![\d])/g))
    purity.push({ start: m.index, end: m.index + m[0].length });
  for (const p of purity) mask(masked, p);

  // Quantity.
  let quantity = 1;
  let quantitySpan: Span | undefined;
  const qtyRes = [
    new RegExp(`(?:sl|so luong)\\s*[:=]?\\s*(\\d{1,4})(?![\\d])`, 'u'),
    new RegExp(`(?<![\\d.,${LETTER}])(\\d{1,4})\\s?${QTY_UNIT}(?![${LETTER}\\d])`, 'u'),
    new RegExp(`(?<![${LETTER}\\d])x\\s?(\\d{1,3})(?![\\d${LETTER}])`, 'u'),
  ];
  for (const re of qtyRes) {
    const m = re.exec(t);
    if (m && ![...Array(m[0].length).keys()].some((k) => masked.has(m.index + k))) {
      quantity = Number.parseInt(m[1], 10);
      quantitySpan = { start: m.index, end: m.index + m[0].length };
      mask(masked, quantitySpan);
      break;
    }
  }

  const money = findMoney(t, masked);

  // Bare "350" after a cue or in a "350/500" pair means thousands.
  for (const m of t.matchAll(/(?<![\d.,\p{L}])\d{2,3}(?![\d]|[.,]\d|\s?(?:k|tr|nghin|ngan|lit)\b)/gu)) {
    const span = { start: m.index, end: m.index + m[0].length };
    if (overlaps(span, money) || [...Array(m[0].length).keys()].some((k) => masked.has(span.start + k))) continue;
    const after = t.slice(span.end);
    const cue = cueBefore(t, 0, span.start);
    const pairedBefore = money.some((s) => s.end <= span.start && PAIR_JOINER.test(t.slice(s.end, span.start)));
    const pairedAfter = /^\s*(?:\/|->|=>|→|~|>)\s*\d/.test(after);
    if (cue || pairedBefore || pairedAfter) {
      money.push({ ...span, value: Number.parseInt(m[0], 10) * 1000, strongCue: false, bareThousands: true });
    }
  }
  // A segment that is only a number: small ones are a quantity ("..., 1.2tr, 3"),
  // larger ones are prices in thousands ("ks01, nhẫn, 350, 500").
  const bareSegment = /(?:^|[,;|\n]|\s[-–—]\s)\s*(\d{1,4})\s*(?=$|[,;|\n]|\s[-–—]\s)/g;
  for (const m of t.matchAll(bareSegment)) {
    const start = m.index + m[0].indexOf(m[1]);
    const span = { start, end: start + m[1].length };
    if (overlaps(span, money) || masked.has(start)) continue;
    const n = Number.parseInt(m[1], 10);
    if (n <= 50 && !quantitySpan) {
      quantity = n;
      quantitySpan = span;
      mask(masked, span);
    } else if (n >= 50 && n < 1000) {
      money.push({ ...span, value: n * 1000, strongCue: false, bareThousands: true });
    }
  }
  money.sort((a, b) => a.start - b.start);
  if (money.some((s) => s.bareThousands)) confidence -= 0.1;

  // Roles from cue words, then from "a/b" or "a -> b" pairs.
  let prevEnd = 0;
  for (const s of money) {
    const cue = cueBefore(t, prevEnd, s.start);
    if (cue) {
      s.role = cue;
      s.strongCue = true;
    }
    prevEnd = s.end;
  }
  for (let i = 0; i + 1 < money.length; i++) {
    const a = money[i];
    const b = money[i + 1];
    if (!a.role && !b.role && PAIR_JOINER.test(t.slice(a.end, b.start))) {
      a.role = 'intake';
      b.role = 'sale';
    }
  }
  for (const s of money) mask(masked, s);

  let intake = money.find((s) => s.role === 'intake');
  let sale = money.find((s) => s.role === 'sale');
  const unassigned = money.filter((s) => !s.role);
  if (money.filter((s) => s.role === 'intake').length > 1 || money.filter((s) => s.role === 'sale').length > 1) {
    warnings.push('Caption có nhiều giá cho cùng một loại, mình lấy giá đầu tiên.');
    confidence -= 0.2;
  }
  if (!intake && !sale && unassigned.length >= 2) {
    // Consignment: the shop pays the consignor less than it sells for.
    const [a, b] = unassigned;
    intake = a.value <= b.value ? a : b;
    sale = intake === a ? b : a;
    confidence -= 0.15;
    if (unassigned.length > 2) {
      warnings.push(`Caption có ${unassigned.length} con số giống giá; mình lấy hai số đầu.`);
      confidence -= 0.2;
    }
  } else if (unassigned.length >= 1) {
    if (intake && !sale) sale = unassigned[0];
    else if (sale && !intake) intake = unassigned[0];
    else if (!intake && !sale) sale = unassigned[0];
  }

  const category = findCategory(t, masked);
  if (category?.fuzzy) confidence -= 0.15;
  if (category) mask(masked, category);

  const known = options.consignors ?? [];
  const found = findConsignor(original, t, masked, category, known);
  // A bare word is only a name guess when the caption also reads as an item ("ảnh đẹp quá" is chat, not stock).
  let consignor = found?.guessed && !category && money.length === 0 ? undefined : found;
  let candidates: KnownConsignor[] | undefined;
  let askedName: string | undefined;
  if (consignor && !consignor.known && known.length && consignor.name) {
    const m = matchRoster(consignor.name, known);
    if (m.hit) {
      if (m.how !== 'same') warnings.push(`Mình hiểu "${consignor.name}" là ${m.hit.name} (${m.hit.code}).`);
      confidence -= m.how === 'typo' ? 0.1 : m.how === 'given name' ? 0.05 : 0;
      consignor = { ...consignor, code: m.hit.code, name: m.hit.name, known: true, guessed: false };
    } else if (m.candidates) {
      candidates = m.candidates;
      askedName = consignor.name;
      consignor = undefined;
    }
  }
  if (consignor?.guessed) confidence -= 0.1;

  let itemName: string | undefined;
  if (category) {
    const parts = [original.slice(category.start, category.end)];
    const tailRe = new RegExp(`\\s+([${LETTER}\\d][${LETTER}\\d]*)`, 'uy');
    let at = category.end;
    for (let n = 0; n < 4; n++) {
      tailRe.lastIndex = at;
      const m = tailRe.exec(original);
      if (!m) break;
      const start = m.index + m[0].length - m[1].length;
      const end = start + m[1].length;
      const fold = t.slice(start, end);
      const isPurity = purity.some((p) => start >= p.start && end <= p.end);
      const isMoney = money.some((x) => start < x.end && x.start < end);
      const isQty = quantitySpan && start < quantitySpan.end && quantitySpan.start < end;
      if (
        isMoney ||
        isQty ||
        ITEM_STOP.has(fold) ||
        HONORIFIC.test(fold) ||
        (consignor && start >= consignor.start && start < consignor.end)
      )
        break;
      if (!isPurity && /^\d/.test(fold)) break;
      parts.push(m[1]);
      at = end;
    }
    itemName = parts.join(' ');
  }

  const d = options.defaults ?? {};
  const reading: CaptionReading = {
    consignorCode: consignor?.code ?? (candidates ? undefined : d.consignorCode),
    consignorName: consignor?.name ?? (consignor || candidates ? undefined : d.consignorName),
    consignorKnown: Boolean(consignor?.known),
    consignorCandidates: candidates,
    categoryCode: category?.code ?? d.categoryCode,
    itemName,
    intakePriceVnd: intake?.value ?? d.intakePriceVnd,
    salePriceVnd: sale?.value ?? d.salePriceVnd,
    quantity,
    missing: [],
    warnings,
    confidence: 0,
    complete: false,
  };

  if (!reading.consignorCode) reading.missing.push('consignor');
  if (!reading.categoryCode) reading.missing.push('category');
  if (reading.intakePriceVnd === undefined) reading.missing.push('intakePrice');
  if (reading.salePriceVnd === undefined) reading.missing.push('salePrice');

  if (
    reading.intakePriceVnd !== undefined &&
    reading.salePriceVnd !== undefined &&
    reading.salePriceVnd < reading.intakePriceVnd
  ) {
    warnings.push('Giá bán đang thấp hơn giá nhập, bạn kiểm tra lại nhé.');
    confidence -= 0.2;
  }
  if (known.length && consignor && !consignor.known) {
    warnings.push(`"${consignor.name ?? consignor.code}" chưa có trong danh sách nhà ký gửi.`);
  }
  if (category?.fuzzy)
    warnings.push(`Mình đoán danh mục là ${category.code} từ "${original.slice(category.start, category.end)}".`);

  reading.complete = reading.missing.length === 0;
  reading.confidence = reading.complete ? Math.max(0.05, Math.round(confidence * 100) / 100) : 0;
  if (!reading.complete) {
    const what = reading.missing.map((f) => FIELD_LABEL[f]).join(', ');
    reading.question =
      reading.missing.length === 4
        ? 'Mình chưa đọc được caption. Bạn gửi lại theo mẫu: <nhà ký gửi>, <danh mục>, <giá nhập>, <giá bán> (VD: Chị Mai, nhẫn, 350k, 1tr2).'
        : `Caption còn thiếu ${what}. Bạn gửi lại kèm ${what} nhé (VD: Chị Mai, nhẫn, nhập 350k, bán 1tr2).`;
    if (candidates) {
      const list = candidates
        .slice(0, 4)
        .map((k) => `${k.name} (${k.code})`)
        .join(', ');
      const more = candidates.length > 4 ? ` và ${candidates.length - 4} người khác` : '';
      const ask = `"${askedName}" khớp với ${candidates.length} nhà ký gửi: ${list}${more}. Bạn ghi rõ họ tên hoặc mã nhé.`;
      const rest = reading.missing.filter((f) => f !== 'consignor');
      reading.question = rest.length
        ? `${ask} Caption cũng còn thiếu ${rest.map((f) => FIELD_LABEL[f]).join(', ')}.`
        : ask;
    }
  }
  return reading;
}
