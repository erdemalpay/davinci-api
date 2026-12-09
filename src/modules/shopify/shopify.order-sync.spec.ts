jest.mock('@shopify/shopify-api/adapters/node', () => ({}), {
  virtual: true,
});

import { ShopifyService } from './shopify.service';

type Row = Record<string, unknown>;

const gid = (type: string, id: string) => `gid://shopify/${type}/${id}`;

// #7936: eski 4 satır Shopify'da NO_RESTOCK ve 0 TL ile çıkarılıp aynıları
// yeniden eklendi; panelde eski satırlar aktif kaldı, tahsilat 6012 oldu.
function build({
  collections,
  netPayment = '3006.0',
}: {
  collections: Row[];
  netPayment?: string;
}) {
  const shopifyOrder = {
    netPaymentSet: { shopMoney: { amount: netPayment } },
    lineItems: {
      edges: [
        { node: { id: gid('LineItem', 'old1'), currentQuantity: 0 } },
        { node: { id: gid('LineItem', 'new1'), currentQuantity: 1 } },
      ],
    },
    refunds: [
      {
        refundLineItems: {
          edges: [
            {
              node: {
                restockType: 'NO_RESTOCK',
                lineItem: { id: gid('LineItem', 'old1') },
              },
            },
          ],
        },
      },
    ],
  };
  const orderService = {
    findByShopifyOrderId: jest.fn(async () => [
      { shopifyOrderLineItemId: 'old1', quantity: 1, status: 'autoserved' },
      { shopifyOrderLineItemId: 'new1', quantity: 1, status: 'autoserved' },
    ]),
    cancelShopifyOrder: jest.fn(async () => null),
    findActiveShopifyCollections: jest.fn(async () => collections),
  };
  const service = Object.assign(Object.create(ShopifyService.prototype), {
    orderService,
    getOrderForSync: jest.fn(async () => shopifyOrder),
    addShopifyLineItems: jest.fn(async () => ({
      createdOrders: [],
      addedAmount: 0,
      collectionId: null,
    })),
  });
  return { service, orderService };
}

const user = { _id: 'erdem' };

describe('syncShopifyOrder', () => {
  it('#7936: Shopifyda cikarilan satiri stok eklemeden iptal eder, tahsilat Shopify ile tutar', async () => {
    const { service, orderService } = build({
      collections: [{ amount: 3006 }],
    });

    const result = await service.syncShopifyOrder(user, '19014082363449');

    expect(orderService.cancelShopifyOrder).toHaveBeenCalledTimes(1);
    expect(orderService.cancelShopifyOrder).toHaveBeenCalledWith(
      user,
      'old1',
      1,
      false,
    );
    expect(result).toEqual({
      cancelledCount: 1,
      addedCount: 0,
      panelAmount: 3006,
      shopifyNetPayment: 3006,
      isAmountMatched: true,
    });
  });

  it('tahsilat kargo ve indirimle Shopify net odemesinden farkliysa bildirir', async () => {
    const { service } = build({
      collections: [
        { amount: 6012, shopifyDiscountAmount: 100, shopifyShippingAmount: 50 },
      ],
    });

    const result = await service.syncShopifyOrder(user, '19014082363449');

    expect(result.panelAmount).toBe(5962);
    expect(result.isAmountMatched).toBe(false);
  });
});
