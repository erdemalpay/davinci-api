import { OrderStatus } from '../order/order.dto';
import { TableTypes } from '../table/table.dto';
import { CustomerOrderService } from './customer-order.service';

jest.mock('../shopify/shopify.service', () => ({ ShopifyService: class {} }));

const customer = { _id: 7, name: 'Ayşe', surname: 'Demir' };
const item = {
  _id: 1,
  name: 'Latte',
  price: 180,
  category: 14,
  shownInMenu: true,
  locations: [2],
};
const category = { _id: 14, kitchen: 'bar', active: true, locations: [2] };
const dto = {
  requestId: '3f0c7a52-6f0e-4b53-9d0f-0c4f3a1f8a11',
  code: 'https://menu.example.com/2/14',
  table: 50,
  lines: [{ item: 1, quantity: 2, price: 180 }],
};

function build({
  isOpen = true,
  table = {},
  item: itemChanges = {},
  category: categoryChanges = {},
  kitchen = {},
}: Record<string, any> = {}) {
  const claimed = new Set<string>();
  const requestModel = {
    create: jest.fn(async ({ _id }) => {
      if (claimed.has(_id)) throw { code: 11000 };
      claimed.add(_id);
    }),
    deleteOne: jest.fn(async ({ _id }) => claimed.delete(_id)),
  };
  const orderModel = { countDocuments: jest.fn(async () => 0) };
  const accountService = {
    todaysActivityPlayer: jest.fn(() => '7'),
    rememberActivityPlayer: jest.fn(async () => undefined),
  };
  const orderService = { createMultipleOrder: jest.fn(async () => undefined) };
  const service = new CustomerOrderService(
    requestModel as never,
    orderModel as never,
    accountService as never,
    {
      findAllKitchens: async () => [{ _id: 'bar', ...kitchen }],
      findItemById: async () => ({ ...item, ...itemChanges }),
      findCategoryById: async () => ({ ...category, ...categoryChanges }),
    } as never,
    orderService as never,
    {
      findPanelSettings: async () => ({ isAppOrderingEnabled: isOpen }),
    } as never,
    {
      findOpenTableByName: async () =>
        table && { _id: 50, location: 2, type: TableTypes.NORMAL, ...table },
    } as never,
    {
      findByIdWithoutPopulate: async () => ({
        _id: 'dv',
        name: 'Da Vinci',
        password: 'hash',
      }),
    } as never,
  );
  const create = (changes = {}, customerChanges = {}) =>
    service.create(
      { ...customer, ...customerChanges } as never,
      { ...dto, ...changes } as never,
    );
  return { service, create, orderService, orderModel, accountService };
}

describe('CustomerOrderService.create', () => {
  it('sends the order to the bar under a safe creator and a short name', async () => {
    const { create, orderService } = build();

    await create();

    const [creator, orders] = orderService.createMultipleOrder.mock
      .calls[0] as unknown as [object, object[]];
    expect(creator).toEqual({ _id: 'dv', name: 'Da Vinci' });
    expect(orders).toEqual([
      expect.objectContaining({
        item: 1,
        quantity: 2,
        unitPrice: 180,
        status: OrderStatus.PENDING,
        customerAccount: 7,
        customerName: 'Ayşe D.',
      }),
    ]);
  });

  it('asks the kitchen first when it confirms its orders', async () => {
    const { create, orderService } = build({
      kitchen: { isConfirmationRequired: true },
    });

    await create();

    const [, orders] = orderService.createMultipleOrder.mock
      .calls[0] as unknown as [object, { status: string }[]];
    expect(orders[0].status).toBe(OrderStatus.CONFIRMATIONREQ);
  });

  it('creates a resent order only once', async () => {
    const { create, orderService } = build();

    await Promise.all([create(), create()]);

    expect(orderService.createMultipleOrder).toHaveBeenCalledTimes(1);
  });

  it('lets a failed order be sent again', async () => {
    const { create, orderService } = build();
    orderService.createMultipleOrder.mockRejectedValueOnce(new Error('db'));

    await expect(create()).rejects.toMatchObject({ status: 500 });
    await create();

    expect(orderService.createMultipleOrder).toHaveBeenCalledTimes(2);
  });

  it('does not allow a resend when part of the order was saved', async () => {
    const { create, orderService, orderModel } = build();
    orderService.createMultipleOrder.mockRejectedValueOnce(new Error('db'));
    orderModel.countDocuments.mockResolvedValueOnce(1);

    await expect(create()).rejects.toMatchObject({ status: 409 });
    await create();

    expect(orderService.createMultipleOrder).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['ordering is off', { isOpen: false }, {}, {}, 403],
    ['the customer is blocked', {}, {}, { isOrderingBlocked: true }, 403],
    ['the table is not opened', { table: null }, {}, {}, 404],
    ['another party sits there now', {}, { table: 49 }, {}, 409],
    ['the code is not a table', {}, { code: 'x' }, {}, 400],
    ['the price changed', { item: { price: 190 } }, {}, {}, 409],
    ['the item is hidden', { item: { shownInMenu: false } }, {}, {}, 409],
    ['it is an entry fee', { category: { isAutoServed: true } }, {}, {}, 409],
    ['it is a game', { category: { isOnlineOrder: true } }, {}, {}, 409],
  ])('refuses when %s', async (_name, setup, changes, who, status) => {
    const { create, orderService } = build(setup);

    await expect(create(changes, who)).rejects.toMatchObject({ status });
    expect(orderService.createMultipleOrder).not.toHaveBeenCalled();
  });

  describe('at an activity table', () => {
    const table = { type: TableTypes.ACTIVITY };

    it.each([undefined, '0', '00'])('refuses player %p', async (player) => {
      const { create } = build({ table });

      await expect(create({ player })).rejects.toMatchObject({ status: 400 });
    });

    it('writes and remembers the player number', async () => {
      const { create, orderService, accountService } = build({ table });

      await create({ player: '07' });

      const [, orders] = orderService.createMultipleOrder.mock
        .calls[0] as unknown as [object, object[]];
      expect(orders[0]).toMatchObject({
        activityTableName: '14',
        activityPlayer: '7',
      });
      expect(accountService.rememberActivityPlayer).toHaveBeenCalledWith(
        7,
        '7',
      );
    });
  });
});
