import {
  backInStockLowStock,
  backInStockPrices,
  formatBackInStockPrice,
} from './back-in-stock-price';

describe('formatBackInStockPrice', () => {
  it('formats Shopify prices like the email always showed them', () => {
    expect(formatBackInStockPrice('2999.00')).toBe('2.999,00TL');
    expect(formatBackInStockPrice('4899')).toBe('4.899,00TL');
    expect(formatBackInStockPrice(149.5)).toBe('149,50TL');
  });

  it('returns undefined when there is no usable price', () => {
    expect(formatBackInStockPrice(undefined)).toBeUndefined();
    expect(formatBackInStockPrice(null)).toBeUndefined();
    expect(formatBackInStockPrice('')).toBeUndefined();
    expect(formatBackInStockPrice('abc')).toBeUndefined();
  });
});

describe('backInStockPrices', () => {
  it('adds the struck-through regular price only when on sale', () => {
    expect(
      backInStockPrices({ price: '1199.00', compareAtPrice: '1499.00' }),
    ).toEqual({ price: '1.199,00TL', compareAtPrice: '1.499,00TL' });
    expect(
      backInStockPrices({ price: '1199.00', compareAtPrice: '1199.00' }),
    ).toEqual({ price: '1.199,00TL', compareAtPrice: undefined });
    expect(
      backInStockPrices({ price: '1199.00', compareAtPrice: null }),
    ).toEqual({ price: '1.199,00TL', compareAtPrice: undefined });
    expect(backInStockPrices(undefined)).toEqual({
      price: undefined,
      compareAtPrice: undefined,
    });
  });
});

describe('backInStockLowStock', () => {
  it('flags only stock between 1 and 49', () => {
    expect(backInStockLowStock(3)).toBe('true');
    expect(backInStockLowStock(49)).toBe('true');
    expect(backInStockLowStock(50)).toBeUndefined();
    expect(backInStockLowStock(235)).toBeUndefined();
    expect(backInStockLowStock(0)).toBeUndefined();
    expect(backInStockLowStock(null)).toBeUndefined();
    expect(backInStockLowStock(undefined)).toBeUndefined();
  });
});
