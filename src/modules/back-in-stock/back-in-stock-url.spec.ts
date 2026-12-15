import { backInStockProductUrl } from './back-in-stock-url';

describe('backInStockProductUrl', () => {
  it('links kutuoyunual products to kutuoyunual.com', () => {
    expect(
      backInStockProductUrl('qu3yde-0z.myshopify.com', '/products/dune'),
    ).toBe('https://kutuoyunual.com/products/dune');
  });

  it('keeps the shop domain for shops without their own domain', () => {
    expect(
      backInStockProductUrl('other-shop.myshopify.com', '/products/dune'),
    ).toBe('https://other-shop.myshopify.com/products/dune');
  });
});
