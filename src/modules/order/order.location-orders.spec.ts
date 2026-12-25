jest.mock('@shopify/shopify-api/adapters/node', () => ({}), {
  virtual: true,
});

import { OrderStatus } from './order.dto';
import { OrderService } from './order.service';

const buildService = (found: object | null) => {
  const orderModel = { exists: jest.fn().mockResolvedValue(found) };
  const dependencies = [undefined, undefined, orderModel];
  const service = new OrderService(
    ...(dependencies as unknown as ConstructorParameters<typeof OrderService>),
  );
  return { service, orderModel };
};

describe('OrderService lokasyondaki siparişler', () => {
  it('iptal edilenler dışında sipariş var mı bakar', async () => {
    const { service, orderModel } = buildService({ _id: 1 });
    await expect(service.hasOrderAtLocation(18)).resolves.toBe(true);
    expect(orderModel.exists).toHaveBeenCalledWith({
      location: 18,
      quantity: { $gt: 0 },
      status: { $ne: OrderStatus.CANCELLED },
    });
  });

  it('ödenmemiş siparişte iptal ve iade edilenleri saymaz', async () => {
    const { service, orderModel } = buildService({ _id: 1 });
    await expect(service.hasUnpaidOrderAtLocation(18)).resolves.toBe(true);
    expect(orderModel.exists).toHaveBeenCalledWith({
      location: 18,
      status: { $nin: [OrderStatus.CANCELLED, OrderStatus.RETURNED] },
      $expr: { $lt: ['$paidQuantity', '$quantity'] },
    });
  });

  it('sipariş yoksa false döner', async () => {
    const { service } = buildService(null);
    await expect(service.hasOrderAtLocation(18)).resolves.toBe(false);
    await expect(service.hasUnpaidOrderAtLocation(18)).resolves.toBe(false);
  });
});
