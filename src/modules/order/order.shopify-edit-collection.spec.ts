jest.mock('@shopify/shopify-api/adapters/node', () => ({}), {
  virtual: true,
});

import { OrderCollectionStatus } from './order.dto';
import { OrderService } from './order.service';

type Row = Record<string, unknown>;

// #7936: sipariş düzenlemede ekleme ve iptal webhook'ları 0,3 sn arayla geliyor.
function build(collections: Row[]) {
  const withToObject = (row: Row) => ({ ...row, toObject: () => ({ ...row }) });
  const find = (filter: Row) =>
    collections.filter(
      (c) =>
        c.shopifyId === filter.shopifyId &&
        (filter.status === OrderCollectionStatus.CANCELLED
          ? c.status === OrderCollectionStatus.CANCELLED
          : c.status !== OrderCollectionStatus.CANCELLED),
    );
  const collectionModel = {
    findOne: jest.fn((filter: Row) => {
      const matches = find(filter);
      const result = Promise.resolve(
        matches[0] ? withToObject(matches[0]) : null,
      );
      return Object.assign(result, {
        sort: jest.fn(async () => {
          const last = matches[matches.length - 1];
          return last ? withToObject(last) : null;
        }),
      });
    }),
    findByIdAndUpdate: jest.fn(async (id: number) => ({ _id: id })),
    create: jest.fn(async (doc: Row) => ({ _id: 99, ...doc })),
  };
  const websocketGateway = { emitCollectionChanged: jest.fn() };
  const service = Object.assign(Object.create(OrderService.prototype), {
    collectionModel,
    websocketGateway,
  });
  return { service, collectionModel, websocketGateway };
}

const newOrders = [{ order: 241476, paidQuantity: 1 }];

describe('addOrdersToShopifyCollection', () => {
  it('aktif collection varsa satirlari ona ekler', async () => {
    const { service, collectionModel } = build([
      { _id: 1, shopifyId: '7936', status: OrderCollectionStatus.PAID },
    ]);

    await service.addOrdersToShopifyCollection('7936', newOrders, 899);

    expect(collectionModel.findByIdAndUpdate).toHaveBeenCalledWith(
      1,
      { $push: { orders: { $each: newOrders } }, $inc: { amount: 899 } },
      { new: true },
    );
    expect(collectionModel.create).not.toHaveBeenCalled();
  });

  it('aktif collection yoksa son iptal edilen collectiondan kopyalayip yeni PAID collection acar', async () => {
    const { service, collectionModel, websocketGateway } = build([
      {
        _id: 5,
        shopifyId: '7936',
        shopifyOrderNumber: '7936',
        paymentMethod: 'kutuoyunual',
        location: 4,
        amount: 3006,
        status: OrderCollectionStatus.CANCELLED,
        cancelledAt: new Date('2026-11-16T22:10:36Z'),
        cancelledBy: 'dv',
        orders: [{ order: 241110, paidQuantity: 1 }],
      },
    ]);

    const result = await service.addOrdersToShopifyCollection(
      '7936',
      newOrders,
      899,
    );

    expect(collectionModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: undefined,
        shopifyId: '7936',
        shopifyOrderNumber: '7936',
        paymentMethod: 'kutuoyunual',
        location: 4,
        status: OrderCollectionStatus.PAID,
        orders: newOrders,
        amount: 899,
        cancelledAt: undefined,
        cancelledBy: undefined,
      }),
    );
    expect(collectionModel.findByIdAndUpdate).not.toHaveBeenCalled();
    expect(websocketGateway.emitCollectionChanged).toHaveBeenCalledWith(result);
  });

  it('hic collection yoksa 404 firlatir', async () => {
    const { service } = build([]);

    await expect(
      service.addOrdersToShopifyCollection('7936', newOrders, 899),
    ).rejects.toThrow('Collection not found');
  });
});
