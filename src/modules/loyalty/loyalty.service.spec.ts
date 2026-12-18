import { HttpException, Logger } from '@nestjs/common';
import { LoyaltyService, pointsFor, rateFor } from './loyalty.service';
import {
  LoyaltyCouponStatus,
  LoyaltyTransactionSchema,
  LoyaltyTransactionType,
} from './loyalty.schema';

jest.mock('../shopify/shopify.service', () => ({
  ShopifyService: class ShopifyService {},
}));
jest.mock('../websocket/websocket.gateway', () => ({
  AppWebSocketGateway: class AppWebSocketGateway {},
}));

// A Mongoose model stand-in: `new Model(doc).save()` plus static queries.
const makeModel = (statics: Record<string, jest.Mock> = {}) => {
  const saved: any[] = [];
  const Model: any = jest.fn().mockImplementation((doc) => ({
    ...doc,
    save: jest.fn().mockImplementation(async () => {
      saved.push(doc);
      return doc;
    }),
  }));
  Object.assign(Model, statics);
  Model.saved = saved;
  return Model;
};

const settings = {
  isActive: true,
  earnRate: 3,
  couponValidityDays: 30,
  minRedeemPoints: 50,
};

const setup = (
  overrides: {
    settings?: Partial<typeof settings>;
    account?: any;
    earn?: any;
    reversals?: any[];
    usedCoupon?: any;
    graphql?: jest.Mock;
    preOrderRow?: any;
  } = {},
) => {
  const account = overrides.account ?? null;
  const accountModel = makeModel({
    findOne: jest.fn().mockResolvedValue(account),
    findById: jest.fn().mockResolvedValue(account),
    findOneAndUpdate: jest
      .fn()
      .mockImplementation(async (filter, update) =>
        account &&
        (filter.balance?.$gte === undefined ||
          account.balance >= filter.balance.$gte)
          ? { ...account, balance: account.balance + update.$inc.balance }
          : null,
      ),
    updateOne: jest.fn().mockResolvedValue({}),
  });
  const transactionModel = makeModel({
    findOne: jest.fn().mockResolvedValue(overrides.earn ?? null),
    find: jest.fn().mockResolvedValue(overrides.reversals ?? []),
  });
  const couponModel = makeModel({
    findOne: jest.fn().mockResolvedValue(overrides.usedCoupon ?? null),
    findOneAndUpdate: jest
      .fn()
      .mockImplementation(async () =>
        overrides.usedCoupon
          ? { ...overrides.usedCoupon, status: LoyaltyCouponStatus.RETURNED }
          : null,
      ),
    updateMany: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
  });
  const settingsModel = makeModel({
    findById: jest
      .fn()
      .mockResolvedValue({ ...settings, ...overrides.settings }),
  });
  const orderModel = makeModel({
    exists: jest.fn().mockResolvedValue(overrides.preOrderRow ?? null),
  });
  const session = {
    withTransaction: jest.fn(async (work) => work()),
    endSession: jest.fn(),
  };
  const conn = { startSession: jest.fn().mockResolvedValue(session) };
  const shopifyService = {
    adminGraphQL: overrides.graphql ?? jest.fn(),
    getCustomerById: jest.fn(),
  };
  const websocketGateway = { emitLoyaltyChanged: jest.fn() };
  const service = new LoyaltyService(
    accountModel,
    transactionModel,
    couponModel,
    settingsModel,
    orderModel,
    conn as never,
    shopifyService as never,
    websocketGateway as never,
  );
  return {
    service,
    accountModel,
    transactionModel,
    couponModel,
    orderModel,
    shopifyService,
  };
};

const order = (fields: Record<string, any> = {}) => ({
  id: 5001,
  name: '#1001',
  current_subtotal_price: '1250.00',
  source_name: 'web',
  customer: {
    id: 777,
    email: 'a@b.c',
    first_name: 'Ada',
    last_name: 'Kaya',
  },
  ...fields,
});

beforeEach(() => jest.spyOn(Logger.prototype, 'log').mockImplementation());
afterEach(() => jest.restoreAllMocks());

describe('pointsFor', () => {
  it('rounds down to whole points', () => {
    expect(pointsFor(1250, 3)).toBe(37);
    expect(pointsFor(100, 3)).toBe(3);
    expect(pointsFor(33.33, 3)).toBe(0);
    expect(pointsFor(-50, 3)).toBe(0);
  });
});

describe('LoyaltyService.earnForOrder', () => {
  const account = { _id: 1, shopifyCustomerId: '777', balance: 10 };

  it('credits rate % of the order subtotal once fulfilled', async () => {
    const { service, accountModel, transactionModel } = setup({ account });

    await service.earnForOrder(order());

    expect(accountModel.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: 1 },
      expect.objectContaining({ $inc: { balance: 37, totalEarned: 37 } }),
      expect.anything(),
    );
    expect(transactionModel.saved[0]).toMatchObject({
      type: LoyaltyTransactionType.EARN,
      change: 37,
      balanceAfter: 47,
      shopifyOrderId: '5001',
      orderAmount: 1250,
      rate: 3,
    });
  });

  it.each([
    ['program is off', {}, { isActive: false }],
    ['guest order', { customer: null }, {}],
    ['test order', { test: true }, {}],
    ['cancelled order', { cancelled_at: '2026-11-14T10:00:00Z' }, {}],
    ['cafe POS sale', { source_name: 'pos' }, {}],
    ['too small for a point', { current_subtotal_price: '20.00' }, {}],
  ])('skips a %s', async (_label, fields, settingsOverride) => {
    const { service, accountModel } = setup({
      account,
      settings: settingsOverride,
    });

    expect(await service.earnForOrder(order(fields))).toBeNull();
    expect(accountModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('gives nothing for a pre-order placed before the program started', async () => {
    const { service, accountModel, orderModel } = setup({
      account,
      preOrderRow: { _id: 1 },
    });

    expect(
      await service.earnForOrder(
        order({ created_at: '2026-12-03T23:59:59+03:00' }),
      ),
    ).toBeNull();
    expect(orderModel.exists).toHaveBeenCalledWith({
      shopifyOrderId: '5001',
      isPreOrder: true,
      status: { $ne: 'cancelled' },
    });
    expect(accountModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it.each([
    ['an old order without pre-orders', '2026-11-20T10:00:00+03:00', null],
    ['a pre-order from 4 December on', '2026-12-04T00:00:00+03:00', { _id: 1 }],
  ])('still credits %s', async (_label, created_at, preOrderRow) => {
    const { service, transactionModel } = setup({ account, preOrderRow });

    await service.earnForOrder(order({ created_at }));

    expect(transactionModel.saved[0]).toMatchObject({ change: 37 });
  });

  it('ignores a repeated webhook for the same order', async () => {
    const { service, transactionModel } = setup({ account });
    transactionModel.mockImplementation((doc) => ({
      ...doc,
      save: jest.fn().mockRejectedValue({ code: 11000 }),
    }));

    expect(await service.earnForOrder(order())).toBeNull();
  });
});

describe('LoyaltyService.reconcileOrder', () => {
  const account = { _id: 1, shopifyCustomerId: '777', balance: 37 };
  const earn = { account: 1, change: 37, rate: 3 };
  const shopifyOrder = (amount: string, cancelledAt: string | null = null) =>
    jest.fn().mockResolvedValue({
      order: {
        name: '#1001',
        cancelledAt,
        currentSubtotalPriceSet: { shopMoney: { amount } },
      },
    });

  it('takes back the points of the refunded part', async () => {
    const { service, transactionModel } = setup({
      account,
      earn,
      graphql: shopifyOrder('1000.00'),
    });

    await service.reconcileOrder('5001');

    expect(transactionModel.saved[0]).toMatchObject({
      type: LoyaltyTransactionType.EARN_REVERSAL,
      change: -7,
      note: 'Sipariş iadesi',
    });
  });

  it('counts earlier reversals so a second refund webhook takes nothing twice', async () => {
    const { service, accountModel } = setup({
      account,
      earn,
      reversals: [{ change: -7 }],
      graphql: shopifyOrder('1000.00'),
    });

    await service.reconcileOrder('5001');

    expect(accountModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('takes back everything on cancel and returns a used coupon', async () => {
    const usedCoupon = { _id: 9, account: 1, code: 'PUAN-ABC', value: 50 };
    const { service, transactionModel, couponModel } = setup({
      account,
      earn,
      usedCoupon,
      graphql: shopifyOrder('0.00', '2026-11-14T10:00:00Z'),
    });

    await service.reconcileOrder('5001');

    expect(transactionModel.saved.map((t) => [t.type, t.change])).toEqual([
      [LoyaltyTransactionType.EARN_REVERSAL, -37],
      [LoyaltyTransactionType.COUPON_RETURN, 50],
    ]);
    expect(couponModel.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: 9, status: LoyaltyCouponStatus.USED },
      { $set: { status: LoyaltyCouponStatus.RETURNED } },
      expect.anything(),
    );
  });

  it('does not ask Shopify about orders that never earned or used points', async () => {
    const graphql = jest.fn();
    const { service } = setup({ account, graphql });

    await service.reconcileOrder('5001');

    expect(graphql).not.toHaveBeenCalled();
  });
});

describe('LoyaltyService.redeem', () => {
  const account = { _id: 1, shopifyCustomerId: '777', balance: 120 };
  const created = jest.fn().mockResolvedValue({
    discountCodeBasicCreate: {
      codeDiscountNode: { id: 'gid://shopify/DiscountCodeNode/1' },
    },
  });

  it('turns points into a single-use coupon only this customer can use', async () => {
    const { service, couponModel, transactionModel } = setup({
      account,
      graphql: created,
    });

    const result = await service.redeem('777', 100);

    expect(result.code).toMatch(/^PUAN-[A-HJ-NP-Z2-9]{8}$/);
    expect(result.balance).toBe(20);
    const input = created.mock.calls[0][1].input;
    expect(input.context.customers.add).toEqual(['gid://shopify/Customer/777']);
    expect(input.usageLimit).toBe(1);
    expect(input.customerGets.value.discountAmount.amount).toBe('100.00');
    expect(input.combinesWith).toEqual({
      orderDiscounts: false,
      productDiscounts: false,
      shippingDiscounts: false,
    });
    expect(couponModel.saved[0]).toMatchObject({
      value: 100,
      status: LoyaltyCouponStatus.ACTIVE,
    });
    expect(transactionModel.saved[0]).toMatchObject({
      type: LoyaltyTransactionType.REDEEM,
      change: -100,
      balanceAfter: 20,
    });
  });

  it('refuses less than the minimum and more than the balance', async () => {
    const { service } = setup({ account, graphql: created });

    await expect(service.redeem('777', 40)).rejects.toThrow(HttpException);
    await expect(service.redeem('777', 200)).rejects.toThrow('Yetersiz puan');
  });

  it('gives the points back when Shopify cannot create the coupon', async () => {
    const { service, accountModel, couponModel } = setup({
      account,
      graphql: jest.fn().mockRejectedValue(new Error('Shopify down')),
    });
    jest.spyOn(Logger.prototype, 'error').mockImplementation();

    await expect(service.redeem('777', 100)).rejects.toThrow(
      'Kupon oluşturulamadı',
    );
    expect(accountModel.updateOne).toHaveBeenCalledWith(
      { _id: 1 },
      { $inc: { balance: 100 } },
    );
    expect(couponModel.saved).toHaveLength(0);
  });
});

describe('LoyaltyService.redeem when saving fails', () => {
  it('removes the Shopify coupon and gives the points back', async () => {
    const graphql = jest
      .fn()
      .mockResolvedValueOnce({
        discountCodeBasicCreate: {
          codeDiscountNode: { id: 'gid://shopify/DiscountCodeNode/1' },
        },
      })
      .mockResolvedValueOnce({});
    const { service, accountModel, couponModel } = setup({
      account: { _id: 1, shopifyCustomerId: '777', balance: 120 },
      graphql,
    });
    couponModel.mockImplementation((doc) => ({
      ...doc,
      save: jest.fn().mockRejectedValue(new Error('db down')),
    }));
    jest.spyOn(Logger.prototype, 'error').mockImplementation();

    await expect(service.redeem('777', 100)).rejects.toThrow(
      'Kupon oluşturulamadı',
    );
    expect(graphql).toHaveBeenLastCalledWith(
      expect.stringContaining('discountCodeDelete'),
      { id: 'gid://shopify/DiscountCodeNode/1' },
      'discountCodeDelete.userErrors',
    );
    expect(accountModel.updateOne).toHaveBeenCalledWith(
      { _id: 1 },
      { $inc: { balance: 100 } },
    );
  });
});

describe('LoyaltyService.returnCoupon', () => {
  const account = { _id: 1, shopifyCustomerId: '777', balance: 20 };
  const coupon = {
    _id: 9,
    account: 1,
    code: 'PUAN-ABCD2345',
    value: 100,
    status: LoyaltyCouponStatus.ACTIVE,
    shopifyDiscountId: 'gid://shopify/DiscountCodeNode/1',
  };
  const manager = { _id: 'erdem', role: { _id: 1 } } as any;

  const prepare = (
    found: any = coupon,
    graphql = jest.fn().mockResolvedValue({}),
  ) => {
    const ctx = setup({ account, graphql });
    ctx.couponModel.findById = jest.fn().mockResolvedValue(found);
    ctx.couponModel.findOneAndUpdate = jest
      .fn()
      .mockResolvedValue({ ...found, status: LoyaltyCouponStatus.RETURNED });
    return { ...ctx, graphql };
  };

  it('deletes the Shopify code, then gives the points back', async () => {
    const { service, graphql, couponModel, transactionModel } = prepare();

    const result = await service.returnCoupon(manager, 9);

    expect(graphql).toHaveBeenCalledWith(
      expect.stringContaining('discountCodeDelete'),
      { id: 'gid://shopify/DiscountCodeNode/1' },
      'discountCodeDelete.userErrors',
    );
    expect(couponModel.findOneAndUpdate.mock.calls[0][0]).toEqual({
      _id: 9,
      status: LoyaltyCouponStatus.ACTIVE,
    });
    expect(result.account.balance).toBe(120);
    expect(transactionModel.saved[0]).toMatchObject({
      type: LoyaltyTransactionType.COUPON_RETURN,
      change: 100,
      couponCode: 'PUAN-ABCD2345',
      createdBy: 'erdem',
    });
  });

  it('is for managers only', async () => {
    const { service, graphql } = prepare();

    await expect(
      service.returnCoupon({ _id: 'gm', role: { _id: 2 } } as any, 9),
    ).rejects.toThrow('sadece yönetici');
    expect(graphql).not.toHaveBeenCalled();
  });

  it('refuses a used or expired coupon', async () => {
    const { service, graphql } = prepare({
      ...coupon,
      status: LoyaltyCouponStatus.USED,
    });

    await expect(service.returnCoupon(manager, 9)).rejects.toThrow(
      'Sadece aktif',
    );
    expect(graphql).not.toHaveBeenCalled();
  });

  it('gives nothing back when Shopify cannot delete the code', async () => {
    const { service, couponModel } = prepare(
      coupon,
      jest.fn().mockRejectedValue(new Error('Shopify down')),
    );
    jest.spyOn(Logger.prototype, 'error').mockImplementation();

    await expect(service.returnCoupon(manager, 9)).rejects.toThrow(
      'silinemedi',
    );
    expect(couponModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('gives nothing back when an order used the coupon meanwhile', async () => {
    const { service, couponModel, transactionModel } = prepare();
    couponModel.findOneAndUpdate.mockResolvedValue(null);

    await expect(service.returnCoupon(manager, 9)).rejects.toThrow(
      'bu arada kullanıldı',
    );
    expect(transactionModel.saved).toHaveLength(0);
  });
});

describe('LoyaltyService.markCouponsUsed', () => {
  it('marks only loyalty coupons of the order used', async () => {
    const { service, couponModel } = setup();

    await service.markCouponsUsed(
      order({ discount_codes: [{ code: 'puan-abcd2345' }, { code: 'YAZ10' }] }),
    );

    expect(couponModel.updateMany).toHaveBeenCalledWith(
      { code: { $in: ['PUAN-ABCD2345'] }, status: LoyaltyCouponStatus.ACTIVE },
      {
        $set: expect.objectContaining({
          status: LoyaltyCouponStatus.USED,
          usedOrderId: '5001',
          usedOrderName: '#1001',
        }),
      },
    );
  });
});

const tiers = [
  { minSpend: 5000, rate: 2 },
  { minSpend: 0, rate: 1 },
  { minSpend: 40000, rate: 5 },
];

describe('rateFor', () => {
  it('picks the highest tier reached by the paid amount', () => {
    expect(rateFor({ tiers } as never, 0)).toBe(1);
    expect(rateFor({ tiers } as never, 4999.99)).toBe(1);
    expect(rateFor({ tiers } as never, 5000)).toBe(2);
    expect(rateFor({ tiers } as never, 120000)).toBe(5);
  });

  it('uses the flat rate without tiers', () => {
    expect(rateFor({ tiers: [], earnRate: 3 } as never, 99999)).toBe(3);
  });
});

describe('LoyaltyService.earnForOrder with tiers', () => {
  const account = { _id: 1, shopifyCustomerId: '777', balance: 0 };
  const standing = (tags: string[], amounts: string[]) =>
    jest.fn().mockResolvedValue({
      customer: {
        tags,
        orders: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [
            ...amounts.map((amount) => ({
              currentSubtotalPriceSet: { shopMoney: { amount } },
            })),
            // Cancelled and cafe orders don't count toward the tier.
            {
              cancelledAt: '2026-11-01T00:00:00Z',
              currentSubtotalPriceSet: { shopMoney: { amount: '90000' } },
            },
            {
              sourceName: 'pos',
              currentSubtotalPriceSet: { shopMoney: { amount: '90000' } },
            },
          ],
        },
      },
    });

  it('earns the rate of the tier the paid amount reaches', async () => {
    const { service, transactionModel } = setup({
      account,
      settings: { tiers, excludedCustomerTag: 'kurumsal' } as never,
      graphql: standing([], ['3000', '2500']),
    });

    await service.earnForOrder(order());

    expect(transactionModel.saved[0]).toMatchObject({ change: 25, rate: 2 });
  });

  it('gives nothing to a customer tagged corporate', async () => {
    const { service, accountModel } = setup({
      account,
      settings: { tiers, excludedCustomerTag: 'kurumsal' } as never,
      graphql: standing(['VIP', 'Kurumsal'], ['60000']),
    });

    expect(await service.earnForOrder(order())).toBeNull();
    expect(accountModel.findOneAndUpdate).not.toHaveBeenCalled();
  });
});

describe('LoyaltyTransactionSchema indexes', () => {
  // The production MongoDB (5.0) refuses these in a partial filter and the
  // index is then never created.
  it('uses only partial filters MongoDB 5.0 supports', () => {
    const filters = (LoyaltyTransactionSchema.indexes() as any[])
      .map(([, options]) => options?.partialFilterExpression)
      .filter(Boolean);

    expect(filters).toHaveLength(2);
    expect(JSON.stringify(filters)).not.toMatch(/\$(in|or|ne|nin|not)\b/);
  });
});
