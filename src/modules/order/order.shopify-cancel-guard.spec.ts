jest.mock('@shopify/shopify-api/adapters/node', () => ({}), {
  virtual: true,
});

import { HttpException, HttpStatus } from '@nestjs/common';
import { OrderStatus } from './order.dto';
import { OrderService } from './order.service';

// #7936: Shopify satırı genel iptal ucuyla iptal edilince stok geri eklendi
// ama tahsilat düşmedi.
function build(order: Record<string, unknown>) {
  const accountingService = { createStock: jest.fn(async () => undefined) };
  const activityService = { addActivity: jest.fn(async () => undefined) };
  const service = Object.assign(Object.create(OrderService.prototype), {
    orderModel: {
      findById: jest.fn(() => ({ populate: jest.fn(async () => order) })),
    },
    accountingService,
    activityService,
  });
  return { service, accountingService, activityService };
}

const user = { _id: 'erdem' };

describe('updateOrder Shopify iptal korumasi', () => {
  it('Shopify satirini genel iptal ucuyla iptal etmeyi reddeder', async () => {
    const { service, accountingService, activityService } = build({
      _id: 241110,
      quantity: 1,
      shopifyOrderLineItemId: '50945827274809',
      item: { itemProduction: [{ isDecrementStock: true, quantity: 1 }] },
    });

    const error = await service
      .updateOrder(user, 241110, { status: OrderStatus.CANCELLED })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(HttpStatus.BAD_REQUEST);
    expect(accountingService.createStock).not.toHaveBeenCalled();
    expect(activityService.addActivity).not.toHaveBeenCalled();
  });
});
