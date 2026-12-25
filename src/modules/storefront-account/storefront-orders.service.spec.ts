jest.mock('@shopify/shopify-api/adapters/node', () => ({}), {
  virtual: true,
});

import {
  CANCEL_REQUEST_TAG,
  CUSTOMER_CANCELLED_TAG,
  editRequestPlan,
  orderState,
  RETURN_REQUEST_TAG,
  STAFF_EMAIL,
  StorefrontOrdersService,
} from './storefront-orders.service';

const NOW = new Date('2026-12-20T12:00:00Z');
const daysAgo = (days: number) =>
  new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000).toISOString();

const fulfillment = (overrides: Record<string, any> = {}) => ({
  id: 'gid://shopify/Fulfillment/1',
  status: 'SUCCESS',
  createdAt: daysAgo(3),
  deliveredAt: null,
  fulfillmentLineItems: {
    nodes: [
      {
        id: 'gid://shopify/FulfillmentLineItem/11',
        quantity: 2,
        lineItem: { name: 'Catan', image: { url: 'https://cdn/catan.png' } },
      },
      {
        id: 'gid://shopify/FulfillmentLineItem/12',
        quantity: 1,
        lineItem: { name: 'Azul', image: null },
      },
    ],
  },
  ...overrides,
});

const order = (overrides: Record<string, any> = {}) => ({
  id: 'gid://shopify/Order/500',
  name: '#8600',
  note: null,
  cancelledAt: null,
  displayFinancialStatus: 'PAID',
  tags: [],
  currentTotalPriceSet: { shopMoney: { amount: '1500.0' } },
  customer: {
    id: 'gid://shopify/Customer/77',
    displayName: 'Ayşe Yılmaz',
    defaultEmailAddress: { emailAddress: 'ayse@example.com' },
  },
  fulfillmentOrders: {
    nodes: [{ deliveryMethod: { methodType: 'SHIPPING' } }],
  },
  fulfillments: [],
  returns: { nodes: [] },
  ...overrides,
});

describe('orderState', () => {
  it('lets the customer cancel before a shipping label exists', () => {
    expect(orderState(order(), NOW).stage).toBe('cancel');
  });

  it('ignores cancelled fulfillments (a deleted label)', () => {
    const state = orderState(
      order({ fulfillments: [fulfillment({ status: 'CANCELLED' })] }),
      NOW,
    );
    expect(state.stage).toBe('cancel');
  });

  it('offers only a cancel request once the label exists', () => {
    const state = orderState(order({ fulfillments: [fulfillment()] }), NOW);
    expect(state.stage).toBe('cancel_request');
  });

  it('remembers a sent cancel request', () => {
    const state = orderState(
      order({ fulfillments: [fulfillment()], tags: [CANCEL_REQUEST_TAG] }),
      NOW,
    );
    expect(state.stage).toBe('cancel_requested');
  });

  it('offers nothing for cancelled or refunded orders', () => {
    expect(orderState(order({ cancelledAt: daysAgo(1) }), NOW).stage).toBe(
      'none',
    );
    expect(
      orderState(order({ displayFinancialStatus: 'REFUNDED' }), NOW).stage,
    ).toBe('none');
  });

  it('opens a 14 day return window after delivery', () => {
    const state = orderState(
      order({ fulfillments: [fulfillment({ deliveredAt: daysAgo(2) })] }),
      NOW,
    );
    expect(state.stage).toBe('return');
    expect(state.returnDeadline).toBe(
      new Date(Date.parse(daysAgo(2)) + 14 * 86400000).toISOString(),
    );
    expect(state.returnableItems).toEqual([
      {
        fulfillmentLineItemId: '11',
        name: 'Catan',
        image: 'https://cdn/catan.png',
        quantity: 2,
      },
      { fulfillmentLineItemId: '12', name: 'Azul', image: null, quantity: 1 },
    ]);
  });

  it('closes the window after 14 days', () => {
    const state = orderState(
      order({
        fulfillments: [
          fulfillment({ createdAt: daysAgo(20), deliveredAt: daysAgo(15) }),
        ],
      }),
      NOW,
    );
    expect(state.stage).toBe('return_expired');
    expect(state.returnableItems).toEqual([]);
  });

  it('treats pick-up orders as delivered when handed over', () => {
    const state = orderState(
      order({
        fulfillmentOrders: {
          nodes: [{ deliveryMethod: { methodType: 'PICK_UP' } }],
        },
        fulfillments: [fulfillment({ createdAt: daysAgo(1) })],
      }),
      NOW,
    );
    expect(state.stage).toBe('return');
  });

  it('assumes delivery 7 days after the label when the carrier never reports it', () => {
    const state = orderState(
      order({ fulfillments: [fulfillment({ createdAt: daysAgo(8) })] }),
      NOW,
    );
    expect(state.stage).toBe('return');
  });

  it('leaves out quantities already in a return, except declined ones', () => {
    const returns = {
      nodes: [
        {
          status: 'REQUESTED',
          createdAt: daysAgo(1),
          returnLineItems: {
            nodes: [
              {
                quantity: 1,
                fulfillmentLineItem: {
                  id: 'gid://shopify/FulfillmentLineItem/11',
                },
              },
            ],
          },
        },
        {
          status: 'DECLINED',
          createdAt: daysAgo(1),
          returnLineItems: {
            nodes: [
              {
                quantity: 1,
                fulfillmentLineItem: {
                  id: 'gid://shopify/FulfillmentLineItem/12',
                },
              },
            ],
          },
        },
      ],
    };
    const state = orderState(
      order({
        fulfillments: [fulfillment({ deliveredAt: daysAgo(2) })],
        returns,
      }),
      NOW,
    );
    expect(state.returnableItems.map((i) => [i.name, i.quantity])).toEqual([
      ['Catan', 1],
      ['Azul', 1],
    ]);
    expect(state.returns.map((r) => r.status)).toEqual([
      'REQUESTED',
      'DECLINED',
    ]);
  });
});

const lineItems = (catan = 2, azul = 1) => ({
  nodes: [
    { id: 'gid://shopify/LineItem/1', name: 'Catan', currentQuantity: catan },
    { id: 'gid://shopify/LineItem/2', name: 'Azul', currentQuantity: azul },
  ],
});
const editRequest = (
  removals: [string, string, number][],
  status = 'REQUESTED',
) => ({
  id: 'gid://shopify/RequestedOrderEdit/9',
  status,
  requestedAt: daysAgo(0),
  lineItems: {
    removals: {
      nodes: removals.map(([id, name, quantity]) => ({
        quantity,
        resolvedQuantity: 0,
        lineItem: { id: `gid://shopify/LineItem/${id}`, name },
      })),
    },
  },
});
const editedOrder = (
  removals: [string, string, number][],
  overrides: Record<string, any> = {},
) =>
  order({
    lineItems: lineItems(),
    requestedOrderEdits: { nodes: [editRequest(removals)] },
    ...overrides,
  });
const WHOLE: [string, string, number][] = [
  ['1', 'Catan', 2],
  ['2', 'Azul', 1],
];

describe('editRequestPlan', () => {
  it('cancels a whole-order request before the label', () => {
    const plan = editRequestPlan(editedOrder(WHOLE), NOW);
    expect(plan.action).toBe('cancel');
    expect(plan.openRequestIds).toEqual(['gid://shopify/RequestedOrderEdit/9']);
  });

  it('turns it into a cancel request once the label exists', () => {
    const plan = editRequestPlan(
      editedOrder(WHOLE, { fulfillments: [fulfillment()] }),
      NOW,
    );
    expect(plan.action).toBe('request');
    expect(plan.wholeOrder).toBe(true);
  });

  it('never auto-cancels a partial request', () => {
    const plan = editRequestPlan(editedOrder([['1', 'Catan', 1]]), NOW);
    expect(plan).toMatchObject({ action: 'request', wholeOrder: false });
  });

  it('does nothing twice or for closed requests and cancelled orders', () => {
    expect(
      editRequestPlan(
        editedOrder(WHOLE, {
          fulfillments: [fulfillment()],
          tags: [CANCEL_REQUEST_TAG],
        }),
        NOW,
      ).action,
    ).toBe('none');
    expect(
      editRequestPlan(
        order({
          lineItems: lineItems(),
          requestedOrderEdits: { nodes: [editRequest(WHOLE, 'RESOLVED')] },
        }),
        NOW,
      ).action,
    ).toBe('none');
    expect(
      editRequestPlan(editedOrder(WHOLE, { cancelledAt: daysAgo(0) }), NOW)
        .action,
    ).toBe('none');
  });
});

describe('StorefrontOrdersService', () => {
  // Servis gerçek saati okur; örnek siparişler NOW'a göre kurulu
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
  });
  afterEach(() => jest.useRealTimers());

  const setup = (shopifyOrder: any) => {
    const calls: { query: string; variables: any }[] = [];
    const shopifyService = {
      adminGraphQL: jest.fn(async (query: string, variables: any) => {
        calls.push({ query, variables });
        if (query.includes('order(id:')) return { order: shopifyOrder };
        if (query.includes('nodes(ids:')) return { nodes: [shopifyOrder] };
        if (query.includes('orderCancel'))
          return {
            orderCancel: { job: { id: 'j' }, orderCancelUserErrors: [] },
          };
        if (query.includes('requestedOrderEditResolve'))
          return { requestedOrderEditResolve: { userErrors: [] } };
        if (query.includes('returnRequest'))
          return {
            returnRequest: {
              return: { id: 'r', status: 'REQUESTED' },
              userErrors: [],
            },
          };
        return {};
      }),
      adminOrderUrl: (id: string) => `https://admin/orders/${id}`,
    };
    const notificationService = {
      findAllEventNotifications: jest.fn(async () => []),
      createNotification: jest.fn(async () => ({})),
    };
    const mailService = { sendMail: jest.fn(async () => ({})) };
    const service = new StorefrontOrdersService(
      shopifyService as any,
      notificationService as any,
      mailService as any,
      {} as any,
    );
    return { service, calls, notificationService, mailService };
  };

  it("hides other customers' orders", async () => {
    const { service } = setup(order());
    await expect(service.cancel('99', '500')).rejects.toMatchObject({
      status: 404,
    });
    expect(await service.getStates('99', '500')).toEqual({ orders: [] });
  });

  it('cancels with refund and restock, tags the order and alerts the team', async () => {
    const { service, calls, notificationService, mailService } = setup(order());
    await expect(service.cancel('77', '500')).resolves.toEqual({
      ok: true,
      stage: 'none',
    });
    const cancel = calls.find((c) => c.query.includes('orderCancel'));
    expect(cancel.query).toContain('restock: true');
    expect(cancel.query).toContain('originalPaymentMethodsRefund: true');
    const tag = calls.find((c) => c.query.includes('tagsAdd'));
    expect(tag.variables.tags).toEqual([CUSTOMER_CANCELLED_TAG]);
    expect(notificationService.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'ONLINEORDERREQUEST',
        selectedRoles: [1],
        message: expect.objectContaining({ key: 'OnlineOrderCancelled' }),
      }),
    );
    expect(mailService.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({ to: STAFF_EMAIL, mailType: 'staff_alert' }),
    );
  });

  it('refuses a direct cancel once the label exists', async () => {
    const { service, calls } = setup(order({ fulfillments: [fulfillment()] }));
    await expect(service.cancel('77', '500')).rejects.toMatchObject({
      status: 400,
    });
    expect(calls.some((c) => c.query.includes('orderCancel'))).toBe(false);
  });

  it('records a cancel request in the note and tags', async () => {
    const { service, calls } = setup(order({ fulfillments: [fulfillment()] }));
    await expect(
      service.requestCancel('77', '500', '  yanlış   adres  '),
    ).resolves.toEqual({ ok: true, stage: 'cancel_requested' });
    const note = calls.find((c) => c.query.includes('orderUpdate'));
    expect(note.variables.input.note).toMatch(/İptal talebi .*: yanlış adres$/);
    const tag = calls.find((c) => c.query.includes('tagsAdd'));
    expect(tag.variables.tags).toEqual([CANCEL_REQUEST_TAG]);
  });

  it('sends a return request for the chosen items only', async () => {
    const { service, calls } = setup(
      order({ fulfillments: [fulfillment({ deliveredAt: daysAgo(1) })] }),
    );
    await service.requestReturn('77', '500', {
      items: [
        { id: '11', quantity: 1 },
        { id: 'not-in-order', quantity: 3 },
      ],
      reason: 'damaged',
      note: 'kutu ezik',
    });
    const request = calls.find((c) => c.query.includes('returnRequest'));
    expect(request.variables.input.returnLineItems).toEqual([
      {
        fulfillmentLineItemId: 'gid://shopify/FulfillmentLineItem/11',
        quantity: 1,
        returnReasonDefinitionId: 'gid://shopify/ReturnReasonDefinition/6',
        customerNote: 'Hasarlı veya kusurlu geldi: kutu ezik',
      },
    ]);
    const tag = calls.find((c) => c.query.includes('tagsAdd'));
    expect(tag.variables.tags).toEqual([RETURN_REQUEST_TAG]);
  });

  it('rejects more items than were delivered and a missing reason', async () => {
    const { service } = setup(
      order({ fulfillments: [fulfillment({ deliveredAt: daysAgo(1) })] }),
    );
    await expect(
      service.requestReturn('77', '500', {
        items: [{ id: '12', quantity: 2 }],
        reason: 'damaged',
      }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      service.requestReturn('77', '500', {
        items: [{ id: '12', quantity: 1 }],
        reason: '',
      }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('cancels a whole-order Shopify request and resolves it', async () => {
    const { service, calls, notificationService } = setup(editedOrder(WHOLE));
    await service.handleRequestedEditWebhook({ data: { order_id: 500 } });
    expect(calls.some((c) => c.query.includes('orderCancel'))).toBe(true);
    const resolve = calls.find((c) =>
      c.query.includes('requestedOrderEditResolve'),
    );
    expect(resolve.variables.input.id).toBe(
      'gid://shopify/RequestedOrderEdit/9',
    );
    expect(notificationService.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.objectContaining({ key: 'OnlineOrderCancelled' }),
      }),
    );
  });

  it('records a Shopify request after the label as a cancel request', async () => {
    const { service, calls, notificationService } = setup(
      editedOrder(WHOLE, { fulfillments: [fulfillment()] }),
    );
    await service.processEditRequests('500');
    expect(calls.some((c) => c.query.includes('orderCancel'))).toBe(false);
    const tag = calls.find((c) => c.query.includes('tagsAdd'));
    expect(tag.variables.tags).toEqual([CANCEL_REQUEST_TAG]);
    const note = calls.find((c) => c.query.includes('orderUpdate'));
    expect(note.variables.input.note).toMatch(/2 × Catan, 1 × Azul$/);
    expect(notificationService.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.objectContaining({
          key: 'OnlineOrderCancelRequested',
        }),
      }),
    );
  });
});
