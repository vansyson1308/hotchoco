import { describe, expect, it } from 'vitest';
import { consignorCodeFromName, foldVi, parseViCaption, readMoneyVnd } from '../src/core/viCaption';
import { HANDWRITTEN } from './fixtures/captions/handwritten';

describe('foldVi', () => {
  it('drops tone marks and keeps length', () => {
    const s = 'Đồng hồ Nhẫn';
    expect(foldVi(s)).toBe('dong ho nhan');
    expect(foldVi(s)).toHaveLength(s.length);
  });
});

describe('readMoneyVnd', () => {
  it.each([
    ['1tr2', 1_200_000],
    ['1.2tr', 1_200_000],
    ['1,2 triệu', 1_200_000],
    ['2 củ', 2_000_000],
    ['1 triệu 2', 1_200_000],
    ['350k', 350_000],
    ['350 nghìn', 350_000],
    ['350.000', 350_000],
    ['1,200,000đ', 1_200_000],
  ])('%s', (token, value) => {
    expect(readMoneyVnd(token)).toBe(value);
  });

  it('returns null for text with no amount', () => {
    expect(readMoneyVnd('nhẫn bạc')).toBeNull();
  });
});

describe('consignorCodeFromName', () => {
  it('folds a name into a stable code', () => {
    expect(consignorCodeFromName('Bảo Ngọc')).toBe('BAO_NGOC');
    expect(consignorCodeFromName('shop Mây')).toBe('SHOP_MAY');
  });
});

describe('parseViCaption on hand-written captions', () => {
  it.each(HANDWRITTEN.map((h) => [h.caption, h] as const))('%s', (_caption, h) => {
    const r = parseViCaption(h.caption);
    expect(r.consignorCode ?? null).toBe(h.consignorCode);
    expect(r.categoryCode ?? null).toBe(h.categoryCode);
    expect(r.intakePriceVnd ?? null).toBe(h.intakePriceVnd);
    expect(r.salePriceVnd ?? null).toBe(h.salePriceVnd);
    expect(r.quantity).toBe(h.quantity ?? 1);
  });
});

describe('parseViCaption behaviour', () => {
  it('keeps the legacy comma format working', () => {
    const r = parseViCaption('KS01, nhẫn, 350k, 1tr2');
    expect(r).toMatchObject({
      consignorCode: 'KS01',
      categoryCode: 'RING',
      intakePriceVnd: 350_000,
      salePriceVnd: 1_200_000,
      complete: true,
    });
    expect(r.confidence).toBeGreaterThan(0.5);
  });

  it('does not read gold or silver purity as a price', () => {
    const r = parseViCaption('Nhẫn vàng 18k, chị Mai, 2tr, 2tr6');
    expect(r.intakePriceVnd).toBe(2_000_000);
    expect(r.salePriceVnd).toBe(2_600_000);
    expect(r.itemName).toContain('vàng 18k');
  });

  it('asks for the intake price when only one price is given', () => {
    const r = parseViCaption('Nhẫn, Trang, 350k, 5 cái');
    expect(r.complete).toBe(false);
    expect(r.missing).toEqual(['intakePrice']);
    expect(r.salePriceVnd).toBe(350_000);
    expect(r.quantity).toBe(5);
    expect(r.question).toContain('giá nhập');
  });

  it('asks for the whole template when nothing is readable', () => {
    const r = parseViCaption('ảnh đẹp quá');
    expect(r.missing).toHaveLength(4);
    expect(r.question).toMatch(/chưa đọc được caption/);
  });

  it('resolves known consignors by name', () => {
    const r = parseViCaption('bông tai của c Mai 120k 200k', {
      consignors: [{ code: 'KS07', name: 'Mai' }],
    });
    expect(r.consignorCode).toBe('KS07');
    expect(r.consignorKnown).toBe(true);
  });

  it('warns about a consignor missing from the known list', () => {
    const r = parseViCaption('bông tai của c Lan 120k 200k', {
      consignors: [{ code: 'KS07', name: 'Mai' }],
    });
    expect(r.consignorKnown).toBe(false);
    expect(r.warnings.join(' ')).toMatch(/chưa có trong danh sách/);
  });

  describe('matching the shop list', () => {
    const roster = [
      { code: 'KS01', name: 'Nguyễn Thị Mai' },
      { code: 'KS02', name: 'Trần Thị Lan' },
      { code: 'KS03', name: 'Lê Ngọc Lan' },
      { code: 'KS04', name: 'Hoàng Bảo Hằng' },
      { code: 'KS05', name: 'Lê Thị Hoa' },
    ];

    it('resolves a given name to the one consignor who has it', () => {
      const r = parseViCaption('chị Mai gửi nhẫn bạc, nhập 350k bán 1tr2', { consignors: roster });
      expect(r).toMatchObject({
        consignorCode: 'KS01',
        consignorName: 'Nguyễn Thị Mai',
        consignorKnown: true,
        complete: true,
      });
      expect(r.warnings.join(' ')).toMatch(/hiểu "Mai" là Nguyễn Thị Mai \(KS01\)/);
    });

    it('resolves a full name with one letter wrong in a long word', () => {
      const r = parseViCaption('Heang Bao Hang, kiềng, 200k, 450k', { consignors: roster });
      expect(r.consignorCode).toBe('KS04');
    });

    it('asks which one when a given name fits several consignors', () => {
      const r = parseViCaption('c Lan, vòng tay, 120k, 200k', {
        consignors: roster,
        defaults: { consignorCode: 'KS09' },
      });
      expect(r.complete).toBe(false);
      expect(r.consignorCode).toBeUndefined();
      expect(r.consignorCandidates?.map((k) => k.code)).toEqual(['KS02', 'KS03']);
      expect(r.question).toBe(
        '"Lan" khớp với 2 nhà ký gửi: Trần Thị Lan (KS02), Lê Ngọc Lan (KS03). Bạn ghi rõ họ tên hoặc mã nhé.',
      );
    });

    it('keeps someone new who only shares a given name, or whose short family name differs', () => {
      expect(parseViCaption('Phạm Thị Mai, nhẫn, 120k, 200k', { consignors: roster }).consignorKnown).toBe(false);
      expect(parseViCaption('Lý Thị Hoa, nhẫn, 120k, 200k', { consignors: roster }).consignorKnown).toBe(false);
      expect(parseViCaption('chị Xuân, nhẫn, 120k, 200k', { consignors: roster }).consignorKnown).toBe(false);
    });

    it('reads the name after "hàng của"', () => {
      expect(parseViCaption('Hàng của Mai: hoa tai vốn 200k bán 250k', { consignors: roster }).consignorCode).toBe(
        'KS01',
      );
      expect(parseViCaption('Hàng của Bảo Ngọc: nhẫn vốn 200k bán 250k')).toMatchObject({
        consignorCode: 'BAO_NGOC',
        consignorName: 'Bảo Ngọc',
      });
    });
  });

  it('fills gaps from defaults', () => {
    const r = parseViCaption('nhẫn 120k 200k', { defaults: { consignorCode: 'KS01' } });
    expect(r.consignorCode).toBe('KS01');
    expect(r.complete).toBe(true);
  });

  it('warns when the sale price is below intake', () => {
    const r = parseViCaption('KS01 nhẫn nhập 500k bán 300k');
    expect(r.warnings.join(' ')).toMatch(/thấp hơn giá nhập/);
  });

  it('guesses a category from a one-letter typo and says so', () => {
    const r = parseViCaption('KS01, dây chuyềm, 100k, 150k');
    expect(r.categoryCode).toBe('NECKLACE');
    expect(r.warnings.join(' ')).toMatch(/đoán danh mục/);
  });
});
