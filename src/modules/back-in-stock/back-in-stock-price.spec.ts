import { formatBackInStockPrice } from './back-in-stock-price';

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
