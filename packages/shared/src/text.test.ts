import { describe, expect, it } from 'vitest';
import { normalizeText, slugify, tokenize } from './text.js';

describe('normalizeText', () => {
  it('folds Vietnamese diacritics, including đ', () => {
    expect(normalizeText('Cầu Giấy')).toBe('cau giay');
    expect(normalizeText('ĐỐNG ĐA')).toBe('dong da');
    expect(normalizeText('Bác sĩ chuyên khoa da liễu')).toBe('bac si chuyen khoa da lieu');
  });

  it('treats precomposed (NFC) and decomposed (NFD) input identically', () => {
    const nfc = 'Tiếng Việt'.normalize('NFC');
    const nfd = 'Tiếng Việt'.normalize('NFD');
    expect(nfc).not.toBe(nfd);
    expect(normalizeText(nfc)).toBe(normalizeText(nfd));
  });

  it('keeps digits, collapses whitespace and strips symbols', () => {
    expect(normalizeText('  Phí  dưới 500.000đ!! ')).toBe('phi duoi 500.000d');
  });
});

describe('tokenize', () => {
  it('drops stopwords in both languages', () => {
    expect(tokenize('Tôi muốn tìm bác sĩ da liễu')).toEqual(['tim', 'bac', 'si', 'da', 'lieu']);
    expect(tokenize('What is the parking fee?')).toEqual(['parking', 'fee']);
  });
});

describe('slugify', () => {
  it('produces ascii slugs', () => {
    expect(slugify('Phòng khám Đa khoa An Bình')).toBe('phong-kham-da-khoa-an-binh');
  });
});
