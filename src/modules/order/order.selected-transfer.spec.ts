jest.mock('@shopify/shopify-api/adapters/node', () => ({}), {
  virtual: true,
});

import { HttpStatus } from '@nestjs/common';
import { User } from '../user/user.schema';
import { OrderService } from './order.service';

const user = { _id: 'sefa' } as unknown as User;
const OLD_TABLE = 89456;
const NEW_TABLE = 89457;

type TransferDoc = {
  _id: number;
  table?: number;
  orders?: number[];
  quantity?: number;
  paidQuantity?: number;
  save: jest.Mock;
};

// 253967 giriş, 253990 su, 253991 kola: üçü de eski masada başlar.
const buildService = () => {
  const save = () => jest.fn(async () => undefined);
  const orders = new Map<number, TransferDoc>(
    [253967, 253990, 253991].map((_id) => [
      _id,
      { _id, table: OLD_TABLE, quantity: 2, paidQuantity: 0, save: save() },
    ]),
  );
  const tables = new Map<number, TransferDoc>([
    [OLD_TABLE, { _id: OLD_TABLE, orders: [...orders.keys()], save: save() }],
    [NEW_TABLE, { _id: NEW_TABLE, orders: [], save: save() }],
  ]);
  const logger = { error: jest.fn() };

  const service = Object.create(OrderService.prototype) as OrderService;
  Object.assign(service, {
    logger,
    orderModel: { findById: jest.fn(async (id: number) => orders.get(id)) },
    tableService: { getTableById: jest.fn(async (id) => tables.get(id)) },
    websocketGateway: {
      emitOrderUpdated: jest.fn(),
      emitSingleTableChanged: jest.fn(),
    },
  });
  const transfer = (...orderIds: number[]) =>
    service.selectedOrderTransfer(
      user,
      orderIds.map((orderId) => ({
        orderId,
        totalQuantity: 2,
        selectedQuantity: 2,
      })),
      NEW_TABLE,
    );
  return { transfer, orders, tables, logger };
};

describe('selectedOrderTransfer', () => {
  it('removes only the moved order from the old table', async () => {
    const { transfer, orders, tables } = buildService();

    await transfer(253990);

    expect(orders.get(253990).table).toBe(NEW_TABLE);
    expect(tables.get(OLD_TABLE).orders).toEqual([253967, 253991]);
    expect(tables.get(NEW_TABLE).orders).toEqual([253990]);
  });

  // 19 Aralık masa 25: ekran eski kaldığı için taşınmış sipariş tekrar
  // gönderildi ve "Failed to transfer order" verdi.
  it('skips an order that is already at the target table', async () => {
    const { transfer, orders, tables } = buildService();
    await transfer(253990);
    tables.get(NEW_TABLE).save.mockClear();

    await transfer(253990);

    expect(tables.get(NEW_TABLE).save).not.toHaveBeenCalled();
    expect(tables.get(NEW_TABLE).orders).toEqual([253990]);
    expect(orders.get(253990).table).toBe(NEW_TABLE);
  });

  it('still moves the rest when one of the orders was already moved', async () => {
    const { transfer, orders, tables } = buildService();
    await transfer(253990);

    await transfer(253990, 253991);

    expect(orders.get(253991).table).toBe(NEW_TABLE);
    expect(tables.get(NEW_TABLE).orders).toEqual([253990, 253991]);
  });

  it('still fails, and logs the reason, when the order could not be moved', async () => {
    const { transfer, orders, logger } = buildService();
    const reason = new Error('write failed');
    orders.get(253990).save.mockRejectedValue(reason);

    await expect(transfer(253990)).rejects.toMatchObject({
      message: 'Failed to transfer order',
      status: HttpStatus.INTERNAL_SERVER_ERROR,
    });
    expect(logger.error).toHaveBeenCalledWith(expect.any(String), reason);
  });
});
