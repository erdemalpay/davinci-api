jest.mock('../location/location.service', () => ({
  LocationService: class LocationService {},
}));
jest.mock('../activity/activity.service', () => ({
  ActivityService: class ActivityService {},
}));
jest.mock('./buttonCall.assignment.service', () => ({
  ButtonCallAssignmentService: class ButtonCallAssignmentService {},
}));
jest.mock('./unmetExplanationRequest.service', () => ({
  UnmetExplanationRequestService: class UnmetExplanationRequestService {},
}));

import { ButtonCallService, callSeconds } from './buttonCall.service';
import { ButtonCallTypeEnum } from './dto/create-buttonCall.dto';

describe('ButtonCallService frees the assignee', () => {
  function build(call: Record<string, unknown> | null) {
    const doc = call && {
      ...call,
      set: jest.fn(),
      save: jest.fn(async () => undefined),
    };
    const buttonCallModel = {
      findOne: jest.fn(async () => doc),
      findById: jest.fn(async () => doc),
      findByIdAndDelete: jest.fn(async () => doc),
    };
    const assignment = { handleStaffAvailabilityChanged: jest.fn() };
    const service = new ButtonCallService(
      buttonCallModel as never,
      {} as never,
      { emitButtonCallChanged: jest.fn() } as never,
      { addActivity: jest.fn(async () => undefined) } as never,
      {} as never,
      assignment as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    return { service, assignment, buttonCallModel };
  }

  const closeDto = { tableName: '5', location: 1, hour: '12:30:00' };

  it('assigns waiting calls right away when a GM closes their call', async () => {
    const { service, assignment } = build({
      _id: 1,
      type: ButtonCallTypeEnum.GAMEMASTERCALL,
      assignedTo: 'mert',
      startHour: '12:20:00',
    });

    await service.close(null, closeDto);

    expect(assignment.handleStaffAvailabilityChanged).toHaveBeenCalledTimes(1);
  });

  it('does nothing extra for an unassigned GM call', async () => {
    const { service, assignment } = build({
      _id: 1,
      type: ButtonCallTypeEnum.GAMEMASTERCALL,
      startHour: '12:20:00',
    });

    await service.close(null, closeDto);

    expect(assignment.handleStaffAvailabilityChanged).not.toHaveBeenCalled();
  });

  it('does nothing extra for an unassigned service call', async () => {
    const { service, assignment } = build({
      _id: 1,
      type: ButtonCallTypeEnum.ORDERCALL,
      startHour: '12:20:00',
    });

    await service.close(null, closeDto);

    expect(assignment.handleStaffAvailabilityChanged).not.toHaveBeenCalled();
  });

  it('frees the assignee of a service call too', async () => {
    const { service, assignment } = build({
      _id: 1,
      type: ButtonCallTypeEnum.ORDERCALL,
      startHour: '12:20:00',
      assignedTo: 'ceren',
    });

    await service.close(null, closeDto);

    expect(assignment.handleStaffAvailabilityChanged).toHaveBeenCalledTimes(1);
  });

  it('frees the assignee when an order closes their service call', async () => {
    const { service, assignment, buttonCallModel } = build({
      _id: 1,
      type: ButtonCallTypeEnum.ORDERCALL,
      assignedTo: 'ceren',
      startHour: '12:20:00',
    });
    const doc = await buttonCallModel.findOne();
    buttonCallModel.findOne.mockReturnValueOnce({
      sort: async () => doc,
    } as never);

    await service.closeOrderCall({ name: '5', location: 1 } as never, null);

    expect(assignment.handleStaffAvailabilityChanged).toHaveBeenCalledTimes(1);
  });

  it('frees the assignee when an open GM call is deleted', async () => {
    const { service, assignment } = build({
      _id: 1,
      type: ButtonCallTypeEnum.GAMEMASTERCALL,
      assignedTo: 'mert',
    });

    await service.remove(1);

    expect(assignment.handleStaffAvailabilityChanged).toHaveBeenCalledTimes(1);
  });
});

describe('ButtonCallService closes the call when a game is added', () => {
  const event = {
    location: 1,
    date: '2026-10-09',
    tableName: '5',
    mentor: 'mert',
  };

  function build(openCall: boolean) {
    const doc = openCall
      ? {
          _id: 3,
          type: ButtonCallTypeEnum.GAMEMASTERCALL,
          assignedTo: 'ali',
          startHour: '12:20:00',
          set: jest.fn(),
          save: jest.fn(async () => undefined),
        }
      : null;
    const buttonCallModel = {
      exists: jest.fn(async () => (doc ? { _id: 3 } : null)),
      findOne: jest.fn(async () => doc),
    };
    const mentor = { _id: 'mert' };
    const service = new ButtonCallService(
      buttonCallModel as never,
      {} as never,
      { emitButtonCallChanged: jest.fn() } as never,
      { addActivity: jest.fn(async () => undefined) } as never,
      {} as never,
      { handleStaffAvailabilityChanged: jest.fn() } as never,
      { findById: jest.fn(async () => mentor) } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    return { service, buttonCallModel, doc };
  }

  it("closes the table's open GM call in the mentor's name", async () => {
    const { service, buttonCallModel, doc } = build(true);

    await service.closeCallOnGameplayAdded(event);

    expect(buttonCallModel.exists).toHaveBeenCalledWith({
      tableName: '5',
      location: 1,
      date: '2026-10-09',
      type: ButtonCallTypeEnum.GAMEMASTERCALL,
      finishHour: { $exists: false },
    });
    expect(buttonCallModel.findOne).toHaveBeenCalledWith(
      expect.objectContaining({ type: ButtonCallTypeEnum.GAMEMASTERCALL }),
    );
    expect(doc!.set).toHaveBeenCalledWith(
      expect.objectContaining({ cancelledBy: 'mert' }),
    );
  });

  it('does nothing when the table has no open GM call', async () => {
    const { service, buttonCallModel } = build(false);

    await service.closeCallOnGameplayAdded(event);

    expect(buttonCallModel.findOne).not.toHaveBeenCalled();
  });

  // Activity tables: the call is closed only at the table the game was for.
  it('closes nothing when no table was picked at an activity table', async () => {
    const { service, buttonCallModel } = build(true);

    await service.closeCallOnGameplayAdded({ ...event, tableName: undefined });

    expect(buttonCallModel.exists).not.toHaveBeenCalled();
  });
});

describe('ButtonCallService queue', () => {
  const lean = (rows: unknown) => ({
    select: () => ({
      sort: () => ({ lean: () => ({ exec: async () => rows }) }),
      lean: async () => rows,
    }),
  });

  function build(calls: unknown[]) {
    const service = new ButtonCallService(
      { find: jest.fn(() => lean(calls)) } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        find: jest.fn(() =>
          lean([
            { _id: 'ayse', name: 'Ayşe Yılmaz' },
            { _id: 'mert', name: 'Mert' },
          ]),
        ),
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    return service;
  }

  const call = (
    _id: number,
    tableName: string,
    type: ButtonCallTypeEnum,
    assignedTo?: string,
  ) => ({ _id, tableName, type, createdAt: new Date(), assignedTo });

  it('tells the table the first name of whoever is coming', async () => {
    const service = build([
      call(1, '3', ButtonCallTypeEnum.GAMEMASTERCALL, 'mert'),
      {
        ...call(2, '5', ButtonCallTypeEnum.GAMEMASTERCALL, 'ayse'),
        gmCallReason: 'QUESTION',
      },
      call(3, '5', ButtonCallTypeEnum.ORDERCALL),
    ]);

    const queue = await service.getTodayQueuePositionsByType({
      tableName: '5',
      location: 1,
    });

    expect(queue[ButtonCallTypeEnum.GAMEMASTERCALL]).toMatchObject({
      isQueued: true,
      position: 2,
      assignedToName: 'Ayşe',
      gmCallReason: 'QUESTION',
    });
    // Not assigned yet: no name.
    expect(queue[ButtonCallTypeEnum.ORDERCALL].assignedToName).toBeUndefined();
  });
});

describe('ButtonCallService TV screen', () => {
  const lean = (rows: unknown) => ({
    select: () => ({ lean: async () => rows }),
  });

  it("shows each call's assignee first name and game", async () => {
    const service = new ButtonCallService(
      {
        find: jest.fn(() =>
          lean([
            {
              _id: 1,
              tableName: '5',
              type: ButtonCallTypeEnum.GAMEMASTERCALL,
              assignedTo: 'ayse',
              game: 10,
            },
            { _id: 2, tableName: '6', type: ButtonCallTypeEnum.ORDERCALL },
          ]),
        ),
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        find: jest.fn(() => lean([{ _id: 'ayse', name: 'Ayşe Yılmaz' }])),
      } as never,
      {} as never,
      { find: jest.fn(() => lean([{ _id: 10, name: 'Catan' }])) } as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const calls = await service.findForScreen(1);

    expect(calls[0]).toMatchObject({
      assignedToName: 'Ayşe',
      gameName: 'Catan',
    });
    expect(calls[1].gameName).toBeUndefined();
  });
});

describe('ButtonCallService order calls', () => {
  const callDoc = (call: Record<string, unknown>) => ({
    startHour: '12:00:00',
    ...call,
    set: jest.fn(),
    save: jest.fn(async () => undefined),
  });
  const leanQuery = (rows: unknown) => {
    const q: Record<string, unknown> = {};
    q.select = () => q;
    q.lean = async () => rows;
    return q;
  };

  function build({
    calls = {} as Record<string, ReturnType<typeof callDoc>>,
    readyOrderLeft = false,
    barKitchens = [{ _id: 'bar' }] as unknown[],
  }) {
    const findOne = jest.fn((filter: { tableName?: string }) => {
      const doc = filter.tableName
        ? calls[filter.tableName] ?? null
        : Object.values(calls)[0] ?? null;
      // closeOrderCall sorts the query, closeOrderReadyCallIfDelivered
      // awaits it directly.
      const result = Promise.resolve(doc) as Promise<unknown> & {
        sort?: () => Promise<unknown>;
      };
      result.sort = () => Promise.resolve(doc);
      return result;
    });
    const orderModel = {
      exists: jest.fn(async () => (readyOrderLeft ? { _id: 1 } : null)),
    };
    const kitchenModel = { find: jest.fn(() => leanQuery(barKitchens)) };
    const assignment = { handleStaffAvailabilityChanged: jest.fn() };
    const service = new ButtonCallService(
      { findOne } as never,
      {} as never,
      { emitButtonCallChanged: jest.fn() } as never,
      { addActivity: jest.fn(async () => undefined) } as never,
      {} as never,
      assignment as never,
      {} as never,
      {} as never,
      {} as never,
      orderModel as never,
      kitchenModel as never,
      {} as never,
    );
    return { service, findOne, orderModel, assignment };
  }

  const user = { _id: 'ali' } as never;

  describe("a table's service call when an order is taken", () => {
    const serviceCall = (tableName: string) =>
      callDoc({
        _id: tableName,
        tableName,
        type: ButtonCallTypeEnum.ORDERCALL,
      });

    it('closes the call of the table itself', async () => {
      const call = serviceCall('5');
      const { service } = build({ calls: { '5': call } });

      const closed = await service.closeOrderCall(
        { name: '5', location: 1, type: 'normal' } as never,
        user,
      );

      expect(closed).toEqual([call]);
    });

    it('on an activity table, only closes the calls of the tables the orders are for', async () => {
      const calls = {
        '12': serviceCall('12'),
        '13': serviceCall('13'),
        Etkinlik: serviceCall('Etkinlik'),
      };
      const { service } = build({ calls });

      const closed = await service.closeOrderCall(
        { name: 'Etkinlik', location: 1, type: 'activity' } as never,
        user,
        ['12', '12', undefined],
      );

      expect(closed).toEqual([calls['12']]);
      expect(calls['13'].set).not.toHaveBeenCalled();
      expect(calls.Etkinlik.set).not.toHaveBeenCalled();
    });
  });
});

describe('ButtonCallService call hours', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    // 21:00:30 in Istanbul.
    jest.setSystemTime(new Date('2026-11-03T18:00:30Z'));
  });
  afterEach(() => jest.useRealTimers());

  function build(open: Record<string, unknown> | null) {
    const doc = open && {
      ...open,
      set: jest.fn(),
      save: jest.fn(async () => undefined),
    };
    const buttonCallModel = {
      findOne: jest.fn(async () => doc),
      create: jest.fn(async (fields: Record<string, unknown>) => fields),
    };
    const service = new ButtonCallService(
      buttonCallModel as never,
      {} as never,
      { emitButtonCallChanged: jest.fn() } as never,
      { addActivity: jest.fn(async () => undefined) } as never,
      {} as never,
      { handleStaffAvailabilityChanged: jest.fn() } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    return { service, buttonCallModel, doc };
  }

  it("starts a call at the server's hour, not the device's", async () => {
    const { service, buttonCallModel } = build(null);

    await service.create({
      tableName: '5',
      location: 1,
      type: ButtonCallTypeEnum.TABLECALL,
      hour: '21:11:00',
    });

    expect(buttonCallModel.create).toHaveBeenCalledWith(
      expect.objectContaining({ startHour: '21:00:30' }),
    );
  });

  it("closes a call at the server's hour, not the device's", async () => {
    const { service, doc } = build({
      _id: 1,
      type: ButtonCallTypeEnum.TABLECALL,
      startHour: '20:58:00',
    });

    await service.close(null, {
      tableName: '5',
      location: 1,
      hour: '20:50:00',
    });

    expect(doc.set).toHaveBeenCalledWith({
      finishHour: '21:00:30',
      duration: '00:02:30',
    });
  });

  it('counts a call open past midnight into the next day', () => {
    expect(callSeconds('23:33:15', '00:01:15')).toBe(28 * 60);
    expect(callSeconds('12:00:00', '12:00:05')).toBe(5);
  });
});

describe("ButtonCallService the bar's order ready calls", () => {
  type Call = {
    _id: number;
    tableName: string;
    type: string;
    location: number;
    startHour: string;
    callCount: number;
    orders?: number[];
    upstairs?: boolean;
    assignedTo?: string;
    set: jest.Mock;
    save: jest.Mock;
  };
  const query = (rows: unknown) => {
    const q: Record<string, unknown> = {};
    q.select = () => q;
    q.sort = () => q;
    q.lean = async () => rows;
    q.then = (resolve: (v: unknown) => unknown) => resolve(rows);
    return q;
  };

  // Tables 1-19 are downstairs, 20 up upstairs.
  function build({
    open = [] as Partial<Call>[],
    ready = [] as { _id: number; table: number }[],
    barKitchens = [{ _id: 'bar' }] as unknown[],
  }) {
    let nextId = 100;
    const assignees = ['ayse', 'mehmet', 'zeynep', 'can'];
    const calls: Call[] = open.map((c) => ({
      tableName: '44',
      type: ButtonCallTypeEnum.ORDERREADYCALL,
      location: 1,
      startHour: '12:00:00',
      callCount: 1,
      ...c,
      _id: c._id ?? nextId++,
      set: jest.fn(),
      save: jest.fn(async () => undefined),
    }));
    const created: Call[] = [];
    const buttonCallModel = {
      find: jest.fn(() => query(calls.filter((c) => !c.set.mock.calls.length))),
      findOne: jest.fn(async () => null),
      create: jest.fn(async (doc: Partial<Call>) => {
        const call = {
          ...doc,
          _id: nextId++,
          callCount: 1,
          set: jest.fn(),
          save: jest.fn(async () => undefined),
        } as Call;
        created.push(call);
        return call;
      }),
    };
    const orderModel = { find: jest.fn(() => query(ready)) };
    const kitchenModel = { find: jest.fn(() => query(barKitchens)) };
    const tableModel = {
      find: jest.fn((filter: { _id: { $in: number[] } }) =>
        query(filter._id.$in.map((id) => ({ _id: id, name: String(id) }))),
      ),
    };
    const assignment = {
      handleStaffAvailabilityChanged: jest.fn(),
      // Someone with an open call gets no other one: each new call goes to
      // the next person.
      assign: jest.fn(async (id: number) => {
        const call = created.find((c) => c._id === id)!;
        call.assignedTo = assignees[created.indexOf(call)];
        return call;
      }),
    };
    const service = new ButtonCallService(
      buttonCallModel as never,
      {} as never,
      { emitButtonCallChanged: jest.fn() } as never,
      { addActivity: jest.fn(async () => undefined) } as never,
      {} as never,
      assignment as never,
      {} as never,
      {} as never,
      {} as never,
      orderModel as never,
      kitchenModel as never,
      tableModel as never,
    );
    return { service, calls, created, orderModel, assignment };
  }

  const user = { _id: 'barista' } as never;
  const press = (service: ButtonCallService) =>
    service.create(
      {
        tableName: '44',
        type: ButtonCallTypeEnum.ORDERREADYCALL,
        location: 1,
      },
      user,
    );
  const orders = (ids: number[], table: number) =>
    ids.map((_id) => ({ _id, table }));

  describe('raising', () => {
    it('gives one person at most 4 tables, the rest go to someone else', async () => {
      const { service, created } = build({
        ready: [
          ...orders([1, 2], 1),
          ...orders([3], 2),
          ...orders([4], 3),
          ...orders([5], 4),
          ...orders([6], 5),
        ],
      });

      await press(service);

      expect(created.map((c) => [c.orders, c.upstairs, c.assignedTo])).toEqual([
        [[1, 2, 3, 4, 5], false, 'ayse'],
        [[6], false, 'mehmet'],
      ]);
    });

    it('raises upstairs orders in a call of their own', async () => {
      const { service, created } = build({
        ready: [...orders([1, 2], 3), ...orders([3], 24)],
      });

      await press(service);

      expect(created.map((c) => [c.orders, c.upstairs, c.assignedTo])).toEqual([
        [[1, 2], false, 'ayse'],
        [[3], true, 'mehmet'],
      ]);
    });

    it('adds new orders to the open call of their floor up to 4 tables waiting', async () => {
      // Table 1 got its order: only tables 2, 3 and 4 are still waiting.
      const { service, calls, created } = build({
        open: [{ _id: 1, orders: [1, 2, 3, 4], upstairs: false }],
        ready: [
          ...orders([2], 2),
          ...orders([3], 3),
          ...orders([4], 4),
          ...orders([5], 5),
          ...orders([6], 6),
        ],
      });

      await press(service);

      expect(calls[0].orders).toEqual([1, 2, 3, 4, 5]);
      expect(calls[0].callCount).toBe(2);
      expect(created.map((c) => c.orders)).toEqual([[6]]);
    });

    it('a new order of a table already on a full call joins that call', async () => {
      const { service, calls, created } = build({
        open: [{ _id: 1, orders: [1, 2, 3, 4] }],
        ready: [
          ...orders([1], 1),
          ...orders([2], 2),
          ...orders([3], 3),
          ...orders([4, 5], 4),
        ],
      });

      await press(service);

      expect(calls[0].orders).toEqual([1, 2, 3, 4, 5]);
      expect(created).toEqual([]);
    });

    it('opens a new call for upstairs orders while a downstairs call is open', async () => {
      const { service, calls, created } = build({
        open: [{ _id: 1, orders: [1], upstairs: false, assignedTo: 'ayse' }],
        ready: [...orders([1], 3), ...orders([2], 22)],
      });

      await press(service);

      expect(calls[0].orders).toEqual([1]);
      expect(created.map((c) => [c.orders, c.upstairs])).toEqual([[[2], true]]);
    });

    it('calls again when nothing new is ready', async () => {
      const { service, calls, created } = build({
        open: [{ _id: 1, orders: [1] }],
        ready: orders([1], 3),
      });

      expect(await press(service)).toBe(calls[0]);
      expect(calls[0].callCount).toBe(2);
      expect(created).toEqual([]);
    });

    it('raises a plain call when nothing is marked ready', async () => {
      const { service, created } = build({});

      await press(service);

      expect(created).toHaveLength(1);
      expect(created[0].orders).toBeUndefined();
    });
  });

  describe('closing', () => {
    it('closes a call once none of its orders is left ready', async () => {
      const { service, calls, assignment } = build({
        open: [
          { _id: 1, orders: [1, 2], assignedTo: 'ayse' },
          { _id: 2, orders: [3], upstairs: true },
        ],
        ready: orders([3], 22),
      });

      const closed = await service.closeOrderReadyCallIfDelivered(1, user);

      expect(closed.map((c) => c._id)).toEqual([1]);
      expect(calls[0].set).toHaveBeenCalledWith(
        expect.objectContaining({ cancelledBy: 'barista' }),
      );
      expect(calls[1].set).not.toHaveBeenCalled();
      // Whoever had the call is free for the next one.
      expect(assignment.handleStaffAvailabilityChanged).toHaveBeenCalled();
    });

    it('keeps a call without orders open while anything is ready', async () => {
      const { service, calls } = build({
        open: [{ _id: 1 }],
        ready: orders([3], 2),
      });

      expect(await service.closeOrderReadyCallIfDelivered(1, user)).toEqual([]);
      expect(calls[0].set).not.toHaveBeenCalled();
    });

    it('checks every kitchen when there is no bar kitchen', async () => {
      const { service, orderModel } = build({
        open: [{ _id: 1 }],
        barKitchens: [],
      });

      await service.closeOrderReadyCallIfDelivered(1, user);

      expect(orderModel.find).toHaveBeenCalledWith(
        expect.not.objectContaining({ kitchen: expect.anything() }),
      );
    });

    it('does nothing without an open order ready call', async () => {
      const { service, orderModel } = build({});

      expect(await service.closeOrderReadyCallIfDelivered(1, user)).toEqual([]);
      expect(orderModel.find).not.toHaveBeenCalled();
    });
  });
});
