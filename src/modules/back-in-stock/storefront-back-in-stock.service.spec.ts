import { HttpException } from '@nestjs/common';

jest.mock('../shopify/shopify.service', () => ({ ShopifyService: class {} }));
jest.mock('./back-in-stock.service', () => ({ BackInStockService: class {} }));

import { SubscriptionStatus } from './back-in-stock.schema';
import {
  emailQuery,
  formatTry,
  StorefrontBackInStockService,
} from './storefront-back-in-stock.service';

const variantResponse = {
  productVariant: {
    title: 'Default Title',
    price: '599.00',
    product: {
      id: 'gid://shopify/Product/8085716533305',
      title: 'Origins Booster',
      handle: 'origins-booster',
    },
  },
};

function setup({ exists = false, customerEmail = 'Musteri@Ornek.com' } = {}) {
  const model = {
    exists: jest.fn().mockResolvedValue(exists ? { _id: 1 } : null),
    updateMany: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
  };
  const backInStockService = {
    createSubscription: jest.fn().mockResolvedValue({}),
    notifyChanged: jest.fn(),
  };
  const shopifyService = {
    storeDomain: jest.fn().mockReturnValue('shop.myshopify.com'),
    adminGraphQL: jest.fn((query: string) =>
      Promise.resolve(
        query.includes('BisCustomer')
          ? { customer: { email: customerEmail } }
          : variantResponse,
      ),
    ),
  };
  const service = new StorefrontBackInStockService(
    model as any,
    backInStockService as any,
    shopifyService as any,
  );
  return { service, model, backInStockService, shopifyService };
}

describe('StorefrontBackInStockService', () => {
  it('formats prices and matches emails case-insensitively', () => {
    expect(formatTry('599.00')).toBe('599,00TL');
    expect(emailQuery('a.b@c.com').test('A.B@C.COM')).toBe(true);
    expect(emailQuery('a.b@c.com').test('axb@c.com')).toBe(false);
  });

  it('reports not subscribed for a guest without asking anything', async () => {
    const { service, model } = setup();
    await expect(service.status(undefined, '123')).resolves.toEqual({
      subscribed: false,
    });
    expect(model.exists).not.toHaveBeenCalled();
  });

  it('uses the account email of a logged-in customer, not the typed one', async () => {
    const { service, backInStockService } = setup();
    await service.subscribe('42', '45153877622841', 'baska@ornek.com');
    expect(backInStockService.createSubscription).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'musteri@ornek.com',
        variantId: '45153877622841',
        productId: '8085716533305',
        productTitle: 'Origins Booster',
        productUrl: '/products/origins-booster',
        variantPrice: '599,00TL',
        shop: 'shop.myshopify.com',
      }),
    );
  });

  it('does not create a second active subscription', async () => {
    const { service, backInStockService } = setup({ exists: true });
    await expect(service.subscribe('42', '45153877622841')).resolves.toEqual({
      subscribed: true,
    });
    expect(backInStockService.createSubscription).not.toHaveBeenCalled();
  });

  it('asks a guest for a valid email', async () => {
    const { service } = setup();
    await expect(
      service.subscribe(undefined, '45153877622841', 'gecersiz'),
    ).rejects.toBeInstanceOf(HttpException);
  });

  it('cancels only the active subscription for that email and variant', async () => {
    const { service, model, backInStockService } = setup();
    await service.cancel('42', 'gid://shopify/ProductVariant/45153877622841');
    const [filter, update] = model.updateMany.mock.calls[0];
    expect(filter.variantId).toBe('45153877622841');
    expect(filter.status).toBe(SubscriptionStatus.ACTIVE);
    expect(filter.email.test('MUSTERI@ornek.com')).toBe(true);
    expect(update.$set.status).toBe(SubscriptionStatus.CANCELLED);
    expect(backInStockService.notifyChanged).toHaveBeenCalled();
  });
});
