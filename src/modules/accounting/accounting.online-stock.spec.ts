jest.mock('@shopify/shopify-api/adapters/node', () => ({}), {
  virtual: true,
});

import { ShopifyService } from '../shopify/shopify.service';
import { AccountingService } from './accounting.service';

const NEORAMA = 2;
const NEORAMA_DEPO = 6;
const ARKADAS = 11;
const PRIME_HUB = 16;

const menuItem = {
  matchedProduct: 'hot_streak',
  shopifyId: '1',
  trendyolBarcode: 'TY',
  hepsiBuradaSku: 'HB',
  n11StockCode: 'N11',
  idefixBarcode: 'IDF',
  onlinePrice: 500,
};
const shopifyProduct = {
  id: 'gid://shopify/Product/1',
  variants: { edges: [{ node: { id: 'gid://shopify/ProductVariant/9' } }] },
};

function build(quantities: Record<number, number>) {
  const stocks = Object.entries(quantities).map(([location, quantity]) => ({
    location: Number(location),
    quantity,
  }));
  const channels = {
    shopifyService: {
      getProductById: jest.fn(async () => shopifyProduct),
      setProductAvailableStock: jest.fn(),
    },
    trendyolService: { updateProductStock: jest.fn() },
    hepsiburadaService: { updateStockByHbSku: jest.fn() },
    n11Service: { pushStock: jest.fn() },
    idefixService: { pushStock: jest.fn() },
  };
  const service = Object.assign(Object.create(AccountingService.prototype), {
    ...channels,
    stockModel: {
      find: jest.fn(async (filter: { location?: { $in: number[] } }) =>
        stocks.filter(
          (stock) =>
            !filter.location || filter.location.$in.includes(stock.location),
        ),
      ),
    },
    menuService: { findByMatchedProduct: jest.fn(async () => menuItem) },
    locationService: {
      findLocationById: jest.fn(async (id: number) => ({
        _id: id,
        shopifyId: [NEORAMA_DEPO, ARKADAS].includes(id) ? `s${id}` : undefined,
      })),
    },
    logger: { error: jest.fn() },
  }) as AccountingService;
  return { service, ...channels };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('online kanallara giden stok', () => {
  it.each([
    ['Neorama Depo', NEORAMA_DEPO],
    ['Prime Hub', PRIME_HUB],
  ])(
    '%s stoğu değişince iki deponun toplamını gönderir',
    async (_, location) => {
      const t = build({ [NEORAMA]: 7, [NEORAMA_DEPO]: 10, [PRIME_HUB]: 100 });

      t.service.updateExternalStocks('hot_streak', location, 10);
      await flush();

      expect(t.shopifyService.setProductAvailableStock).toHaveBeenCalledWith(
        '9',
        NEORAMA_DEPO,
        110,
      );
      expect(t.trendyolService.updateProductStock).toHaveBeenCalledWith(
        'TY',
        NEORAMA_DEPO,
        110,
      );
      expect(t.hepsiburadaService.updateStockByHbSku).toHaveBeenCalledWith(
        'HB',
        110,
        500,
      );
      expect(t.n11Service.pushStock).toHaveBeenCalledWith('N11', 110);
      expect(t.idefixService.pushStock).toHaveBeenCalledWith('IDF', 110, 500);
    },
  );

  it('Neorama Depo bitince ya da eksiye düşünce satış kapanmaz', async () => {
    for (const [depot, total] of [
      [0, 100],
      [-3, 97],
    ]) {
      const t = build({ [NEORAMA_DEPO]: depot, [PRIME_HUB]: 100 });

      t.service.updateExternalStocks('hot_streak', NEORAMA_DEPO, depot);
      await flush();

      expect(t.n11Service.pushStock).toHaveBeenCalledWith('N11', total);
    }
  });

  it('diğer konumlar toplama girmez; Shopify kendi konumunun stoğunu alır', async () => {
    const t = build({ [NEORAMA_DEPO]: 10, [ARKADAS]: 4, [PRIME_HUB]: 100 });

    t.service.updateExternalStocks('hot_streak', ARKADAS, 4);
    await flush();

    expect(t.shopifyService.setProductAvailableStock).toHaveBeenCalledWith(
      '9',
      ARKADAS,
      4,
    );
    expect(t.trendyolService.updateProductStock).not.toHaveBeenCalled();
    expect(t.hepsiburadaService.updateStockByHbSku).not.toHaveBeenCalled();
    expect(t.n11Service.pushStock).not.toHaveBeenCalled();
    expect(t.idefixService.pushStock).not.toHaveBeenCalled();
  });
});

describe('Shopify toplu stok güncelleme', () => {
  it('iki deponun toplamını Neorama Depo konumuna yazar', async () => {
    const setProductAvailableStock = jest.fn();
    const service = Object.assign(Object.create(ShopifyService.prototype), {
      menuService: { getAllShopifyItems: jest.fn(async () => [menuItem]) },
      accountingService: {
        findProductStock: jest.fn(async () => [
          { location: NEORAMA_DEPO, quantity: 10 },
          { location: ARKADAS, quantity: 4 },
          { location: PRIME_HUB, quantity: 100 },
        ]),
      },
      locationService: {
        findAllLocations: jest.fn(async () => [
          { _id: NEORAMA_DEPO, shopifyId: 's6' },
          { _id: ARKADAS, shopifyId: 's11' },
          { _id: PRIME_HUB },
        ]),
      },
      websocketGateway: { emitShopifyProductStockChanged: jest.fn() },
      logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn() },
      getAllProducts: jest.fn(async () => [shopifyProduct]),
      setProductAvailableStock,
    }) as ShopifyService;
    jest.spyOn(console, 'log').mockImplementation();

    await service.updateAllProductStocks();

    const sent = setProductAvailableStock.mock.calls.map((call) =>
      call.slice(1, 3),
    );
    expect(sent).toHaveLength(2);
    expect(sent).toEqual(
      expect.arrayContaining([
        [NEORAMA_DEPO, 110],
        [ARKADAS, 4],
      ]),
    );
  });
});
