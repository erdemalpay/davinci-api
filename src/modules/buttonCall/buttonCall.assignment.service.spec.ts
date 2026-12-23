import { RoleEnum } from '../user/user.dto';
import { cafeHour } from 'src/utils/cafeTime';
import { hourToSeconds } from './buttonCall.assignment';
import { ButtonCallAssignmentService } from './buttonCall.assignment.service';
import {
  DeclineReasonEnum,
  GmCallReasonEnum,
  TableNoticeActionEnum,
} from './dto/create-buttonCall.dto';

// Minimal stand-in for a mongoose query: every builder method returns the
// query and `lean()` resolves to the given rows.
const query = (rows: unknown) => {
  const q: Record<string, unknown> = {};
  for (const method of ['select', 'sort']) {
    q[method] = () => q;
  }
  q.lean = async () => rows;
  return q;
};

const model = (rows: unknown, single?: unknown) => ({
  find: jest.fn(() => query(rows)),
  findOne: jest.fn(() => query(single ?? null)),
  findById: jest.fn(() => query(single ?? null)),
});

describe('ButtonCallAssignmentService.findCandidates', () => {
  const date = '2026-10-05';
  const location = 1;

  function build({
    visits = [] as unknown[],
    users = [] as unknown[],
    explaining = [] as unknown[],
    breaks = [] as unknown[],
    middlemen = [] as unknown[],
    shift = null as unknown,
    locationDoc = null as unknown,
    gameplays = [] as unknown[],
    calls = [] as unknown[],
    hasWaitingOrder = false,
  }) {
    const userModel = model(users);
    const locationModel = model([], locationDoc);
    const service = new ButtonCallAssignmentService(
      model(calls) as never,
      model(visits) as never,
      userModel as never,
      model(breaks) as never,
      model(middlemen) as never,
      model(explaining) as never,
      model(gameplays) as never,
      model([], shift) as never,
      model([]) as never,
      { emitButtonCallChanged: jest.fn() } as never,
      locationModel as never,
      {
        exists: jest.fn(async () => (hasWaitingOrder ? { _id: 1 } : null)),
      } as never,
      model([]) as never,
      { emit: jest.fn() } as never,
      { findOne: () => ({ lean: async () => null }) } as never,
    );
    return { service, userModel };
  }

  const gm = (id: string, games: number[] = []) => ({
    _id: id,
    userGames: games.map((game) => ({ game })),
  });
  const visit = (user: string, startHour = '10:00:00') => ({
    user,
    startHour,
  });

  it('only considers active game masters and game managers in the cafe', async () => {
    const { service, userModel } = build({
      visits: [visit('ali'), visit('ayse')],
      users: [gm('ali'), gm('ayse')],
    });

    await service.findCandidates(location, date, '12:00:00', []);

    expect(userModel.find).toHaveBeenCalledWith({
      _id: { $in: ['ali', 'ayse'] },
      active: true,
      // Managers and public relations only on a day they asked for game
      // master calls.
      $or: [
        { role: { $in: [RoleEnum.GAMEMASTER, RoleEnum.GAMEMANAGER] } },
        {
          role: { $in: [RoleEnum.MANAGER, RoleEnum.PUBLICRELATION] },
          'settings.includeInGameAssignmentsDate': date,
        },
      ],
    });
  });

  it('excludes people explaining or on a break', async () => {
    const { service } = build({
      visits: ['free', 'explaining', 'break'].map((id) => visit(id)),
      users: ['free', 'explaining', 'break'].map((id) => gm(id)),
      explaining: [{ user: 'explaining' }],
      breaks: [{ user: 'break' }],
    });

    const candidates = await service.findCandidates(
      location,
      date,
      '12:00:00',
      [],
    );

    expect(candidates.map((c) => c.userId)).toEqual(['free']);
  });

  it("leaves the day's service staff out of game master calls", async () => {
    const { service } = build({
      visits: [visit('free'), visit('service')],
      users: [gm('free'), gm('service')],
      shift: { shifts: [{ shift: '10:00', chefUser: 'service' }] },
    });

    const candidates = await service.findCandidates(
      location,
      date,
      '12:00:00',
      [],
    );

    expect(candidates.map((c) => c.userId)).toEqual(['free']);
  });

  it('never considers people outside operation, not even as a last resort', async () => {
    const { service } = build({
      visits: [visit('outside'), visit('outside-service')],
      users: [gm('outside'), gm('outside-service')],
      shift: {
        shifts: [
          {
            shift: '10:00',
            chefUser: 'outside-service',
            outsideOperationUsers: ['outside', 'outside-service'],
          },
        ],
      },
    });

    const candidates = await service.findCandidates(
      location,
      date,
      '12:00:00',
      [],
    );

    expect(candidates).toEqual([]);
  });

  it('gives the assistant the games known in the cafe, busy or not, outside operation left out', async () => {
    const { service } = build({
      visits: [visit('ali'), visit('ayse'), visit('kemal')],
      users: [gm('ali', [1, 2]), gm('ayse', [2, 3]), gm('kemal', [9])],
      explaining: [{ user: 'ayse' }],
      shift: {
        shifts: [{ shift: '10:00', outsideOperationUsers: ['kemal'] }],
      },
    });

    const games = await service.findGamesKnownInCafe(location);

    expect([...games].sort()).toEqual([1, 2, 3]);
  });

  it('treats service staff and outside operation as set for the whole day', async () => {
    // Ceren (service staff) and Kemal (outside operation) are marked on the
    // 10:00 slot; both roles hold for the whole day, whatever the hour.
    const { service } = build({
      visits: [visit('ceren'), visit('kemal'), visit('mert')],
      users: [gm('ceren'), gm('kemal'), gm('mert')],
      shift: {
        shifts: [
          {
            shift: '10:00',
            user: ['ceren', 'kemal'],
            chefUser: 'ceren',
            outsideOperationUsers: ['kemal'],
          },
          { shift: '14:00', user: ['mert'] },
        ],
      },
      locationDoc: {
        shifts: [
          { shift: '10:00', shiftEndHour: '18:00' },
          { shift: '14:00', shiftEndHour: '22:00' },
        ],
      },
    });

    const candidates = await service.findCandidates(
      location,
      date,
      '15:00:00',
      [],
    );
    const byId = Object.fromEntries(candidates.map((c) => [c.userId, c]));

    // Ceren is service staff today: no game master calls.
    expect(Object.keys(byId)).toEqual(['mert']);
    expect(byId.mert.isServiceStaff).toBe(false);
  });

  it('excludes people who declined the call', async () => {
    const { service } = build({
      visits: [visit('ali'), visit('ayse')],
      users: [gm('ali'), gm('ayse')],
    });

    const candidates = await service.findCandidates(
      location,
      date,
      '12:00:00',
      ['ali'],
    );

    expect(candidates.map((c) => c.userId)).toEqual(['ayse']);
  });

  it('uses the latest explanation or closed call as last activity, check-in otherwise', async () => {
    const { service } = build({
      visits: [visit('explained', '10:00:00'), visit('new', '16:00:00')],
      users: [gm('explained', [5]), gm('new')],
      gameplays: [
        { mentor: 'explained', startHour: '11:00' },
        { mentor: 'explained', startHour: '13:30' },
      ],
      calls: [
        {
          assignedTo: 'explained',
          assignedHour: '14:15:00',
          finishHour: '14:20:00',
        },
      ],
    });

    const candidates = await service.findCandidates(
      location,
      date,
      '17:00:00',
      [],
    );
    const byId = Object.fromEntries(candidates.map((c) => [c.userId, c]));

    // The call was assigned at 14:15 and closed at 14:20.
    expect(byId.explained.lastActivity).toBe(hourToSeconds('14:20:00'));
    expect(byId.explained.gameplayCountToday).toBe(2);
    expect(byId.explained.knownGames.has(5)).toBe(true);
    expect(byId.new.lastActivity).toBe(hourToSeconds('16:00:00'));
  });

  it('also considers the service role for service calls, as service staff', async () => {
    const { service } = build({
      visits: [visit('gm'), visit('waiter')],
      users: [gm('gm'), { ...gm('waiter'), role: RoleEnum.SERVICE }],
    });

    const candidates = await service.findCandidates(
      location,
      date,
      '12:00:00',
      [],
      'ORDERCALL' as never,
    );
    const byId = Object.fromEntries(candidates.map((c) => [c.userId, c]));

    expect(byId.waiter.isServiceStaff).toBe(true);
    expect(byId.gm.isServiceStaff).toBe(false);
  });

  describe('tiers', () => {
    const withRole = (id: string, role: RoleEnum) => ({ ...gm(id), role });
    const tiersOf = (candidates: { userId: string; tier?: number }[]) =>
      Object.fromEntries(candidates.map((c) => [c.userId, c.tier]));

    it('game master calls: GMs, game manager, then managers, public relations and last resorts; never service staff or the middleman', async () => {
      const { service } = build({
        visits: [
          'gm',
          'gmanager',
          'service',
          'manager',
          'pr',
          'middleman',
          'outside',
        ].map((id) => visit(id)),
        users: [
          withRole('gm', RoleEnum.GAMEMASTER),
          withRole('gmanager', RoleEnum.GAMEMANAGER),
          withRole('service', RoleEnum.GAMEMASTER),
          withRole('manager', RoleEnum.MANAGER),
          withRole('pr', RoleEnum.PUBLICRELATION),
          withRole('middleman', RoleEnum.GAMEMASTER),
          withRole('outside', RoleEnum.GAMEMANAGER),
        ],
        middlemen: [{ user: 'middleman' }],
        shift: {
          shifts: [
            {
              shift: '10:00',
              chefUser: 'service',
              outsideOperationUsers: ['outside'],
            },
          ],
        },
      });

      const candidates = await service.findCandidates(
        location,
        date,
        '12:00:00',
        [],
      );

      // The GM working as service staff today and the middleman get none.
      expect(tiersOf(candidates)).toEqual({
        gm: 0,
        gmanager: 1,
        manager: 2,
        pr: 2,
        outside: 2,
      });
    });

    it('service calls: service staff, GMs, game manager, baristas, then the bar chef', async () => {
      const { service, userModel } = build({
        visits: [
          'waiter',
          'chef-gm',
          'gm',
          'gmanager',
          'barista',
          'barchef',
        ].map((id) => visit(id)),
        users: [
          withRole('waiter', RoleEnum.SERVICE),
          withRole('chef-gm', RoleEnum.GAMEMASTER),
          withRole('gm', RoleEnum.GAMEMASTER),
          withRole('gmanager', RoleEnum.GAMEMANAGER),
          withRole('barista', RoleEnum.BARISTA),
          withRole('barchef', RoleEnum.BARCHEF),
        ],
        shift: { shifts: [{ shift: '10:00', chefUser: 'chef-gm' }] },
      });

      const candidates = await service.findCandidates(
        location,
        date,
        '12:00:00',
        [],
        'ORDERCALL' as never,
        '5',
      );

      expect(userModel.find).toHaveBeenCalledWith(
        expect.objectContaining({
          role: {
            $in: [
              RoleEnum.SERVICE,
              RoleEnum.GAMEMASTER,
              RoleEnum.GAMEMANAGER,
              RoleEnum.BARISTA,
              RoleEnum.BARCHEF,
            ],
          },
        }),
      );
      expect(tiersOf(candidates)).toEqual({
        waiter: 0,
        'chef-gm': 0,
        gm: 1,
        gmanager: 2,
        barista: 3,
        // Not running the bar today: works as a barista.
        barchef: 3,
      });
    });

    it('leaves baristas out of service calls while an order is waiting', async () => {
      const { service } = build({
        visits: [visit('barista'), visit('barista-service')],
        users: [
          withRole('barista', RoleEnum.BARISTA),
          withRole('barista-service', RoleEnum.BARISTA),
        ],
        shift: { shifts: [{ shift: '10:00', chefUser: 'barista-service' }] },
        hasWaitingOrder: true,
      });

      const candidates = await service.findCandidates(
        location,
        date,
        '12:00:00',
        [],
        'ORDERCALL' as never,
      );

      // The day's service staff still gets them.
      expect(candidates.map((c) => c.userId)).toEqual(['barista-service']);
    });

    it('gives no service call to the middleman or anyone outside operation', async () => {
      const { service } = build({
        visits: [visit('middleman'), visit('outside')],
        users: [
          withRole('middleman', RoleEnum.GAMEMASTER),
          withRole('outside', RoleEnum.GAMEMANAGER),
        ],
        middlemen: [{ user: 'middleman' }],
        shift: {
          shifts: [{ shift: '10:00', outsideOperationUsers: ['outside'] }],
        },
      });

      const candidates = await service.findCandidates(
        location,
        date,
        '12:00:00',
        [],
        'ORDERCALL' as never,
      );

      expect(candidates).toEqual([]);
    });

    it("assigns the bar's order ready call like a service call", async () => {
      const { service, userModel } = build({
        visits: ['waiter', 'gm', 'middleman'].map((id) => visit(id)),
        users: [
          withRole('waiter', RoleEnum.SERVICE),
          withRole('gm', RoleEnum.GAMEMASTER),
          withRole('middleman', RoleEnum.GAMEMASTER),
        ],
        middlemen: [{ user: 'middleman' }],
      });

      const candidates = await service.findCandidates(
        location,
        date,
        '12:00:00',
        [],
        'ORDERREADYCALL' as never,
      );

      expect(userModel.find).toHaveBeenCalledWith(
        expect.objectContaining({
          role: expect.objectContaining({
            $in: expect.arrayContaining([RoleEnum.SERVICE, RoleEnum.BARISTA]),
          }),
        }),
      );
      expect(tiersOf(candidates)).toEqual({ waiter: 0, gm: 1 });
    });
  });

  it("doesn't count orders held for the food as waiting at the bar", async () => {
    const orderExists = jest.fn(async () => null);
    const service = new ButtonCallAssignmentService(
      model([]) as never,
      model([visit('barista')]) as never,
      model([{ ...gm('barista'), role: RoleEnum.BARISTA }]) as never,
      model([]) as never,
      model([]) as never,
      model([]) as never,
      model([]) as never,
      model([]) as never,
      model([]) as never,
      { emitButtonCallChanged: jest.fn() } as never,
      model([]) as never,
      { exists: orderExists } as never,
      model([]) as never,
      { emit: jest.fn() } as never,
      { findOne: () => ({ lean: async () => null }) } as never,
    );

    await service.findCandidates(
      location,
      date,
      '12:00:00',
      [],
      'ORDERCALL' as never,
      '5',
    );

    expect(orderExists).toHaveBeenCalledWith(
      expect.objectContaining({ waitsForFood: { $ne: true } }),
    );
  });

  it('excludes people already handling an open call', async () => {
    const { service } = build({
      visits: [visit('ali'), visit('ayse')],
      users: [gm('ali'), gm('ayse')],
      calls: [
        { assignedTo: 'ali', assignedHour: '12:00:00' },
        {
          assignedTo: 'ayse',
          assignedHour: '11:00:00',
          finishHour: '11:10:00',
        },
      ],
    });

    const candidates = await service.findCandidates(
      location,
      date,
      '12:05:00',
      [],
    );

    expect(candidates.map((c) => c.userId)).toEqual(['ayse']);
  });
});

describe('ButtonCallAssignmentService.claim', () => {
  const openCall = {
    _id: 7,
    date: '2026-10-05',
    type: 'GAMEMASTERCALL',
    assignedTo: 'ayse',
  };

  function build(hasOtherOpenCall: boolean) {
    const buttonCallModel = {
      findById: jest.fn(() => query(openCall)),
      exists: jest.fn(async () => (hasOtherOpenCall ? { _id: 3 } : null)),
      findOneAndUpdate: jest.fn(async () => ({
        ...openCall,
        assignedTo: 'ali',
      })),
    };
    const m = () => model([]) as never;
    // The one taking over isn't the middleman.
    const middlemanModel = {
      updateOne: jest.fn(async () => ({ modifiedCount: 0 })),
    };
    const service = new ButtonCallAssignmentService(
      buttonCallModel as never,
      m(),
      m(),
      m(),
      middlemanModel as never,
      m(),
      m(),
      m(),
      m(),
      { emitButtonCallChanged: jest.fn() } as never,
      model([], null) as never,
      model([]) as never,
      model([]) as never,
      { emit: jest.fn() } as never,
      { findOne: () => ({ lean: async () => null }) } as never,
    );
    return { service, buttonCallModel };
  }

  it('lets a free game master take over a call', async () => {
    const { service, buttonCallModel } = build(false);

    const claimed = await service.claim({ _id: 'ali' } as never, 7);

    expect(claimed.assignedTo).toBe('ali');
    expect(buttonCallModel.exists).toHaveBeenCalledWith({
      _id: { $ne: 7 },
      date: '2026-10-05',
      type: { $in: ['GAMEMASTERCALL', 'ORDERCALL', 'ORDERREADYCALL'] },
      assignedTo: 'ali',
      finishHour: { $exists: false },
    });
  });

  it('refuses when the game master already has an open call', async () => {
    const { service, buttonCallModel } = build(true);

    await expect(service.claim({ _id: 'ali' } as never, 7)).rejects.toThrow(
      'You already have an assigned call',
    );
    expect(buttonCallModel.findOneAndUpdate).not.toHaveBeenCalled();
  });
});

describe('ButtonCallAssignmentService table notices', () => {
  const call = {
    _id: 7,
    location: 2,
    tableName: '13',
    type: 'GAMEMASTERCALL',
    gmCallReason: 'EXPLANATION',
    game: 271052,
  };

  function build(found = true) {
    const buttonCallModel = {
      findOneAndUpdate: jest.fn(async () => (found ? call : null)),
    };
    const gateway = { emitButtonCallChanged: jest.fn() };
    const m = () => model([]) as never;
    const service = new ButtonCallAssignmentService(
      buttonCallModel as never,
      m(),
      m(),
      m(),
      m(),
      m(),
      m(),
      m(),
      m(),
      gateway as never,
      model([], null) as never,
      model([]) as never,
      model([]) as never,
      { emit: jest.fn() } as never,
      { findOne: () => ({ lean: async () => null }) } as never,
    );
    return { service, buttonCallModel, gateway };
  }

  it("records what the table's screen did with the message", async () => {
    const { service, buttonCallModel, gateway } = build();

    await service.recordTableNotice(7, {
      location: 2,
      tableName: '13',
      action: TableNoticeActionEnum.SHOWN,
    });

    expect(buttonCallModel.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: 7, location: 2, tableName: '13', type: 'GAMEMASTERCALL' },
      {
        $push: {
          tableNotices: { action: 'SHOWN', hour: expect.any(String) },
        },
      },
      { new: true },
    );
    expect(gateway.emitButtonCallChanged).toHaveBeenCalled();
  });

  it("refuses another table's call", async () => {
    const { service } = build(false);

    await expect(
      service.recordTableNotice(7, {
        location: 2,
        tableName: '14',
        action: TableNoticeActionEnum.CLOSED,
      }),
    ).rejects.toThrow('Call not found');
  });

  it('records the new request when the table picks another game', async () => {
    const { service, buttonCallModel } = build();
    jest.spyOn(service, 'assign').mockResolvedValue(null);

    await service.changeRequest(7, {
      location: 2,
      tableName: '13',
      gmCallReason: GmCallReasonEnum.EXPLANATION,
      game: 99,
    });

    const [, update] = buttonCallModel.findOneAndUpdate.mock
      .calls[0] as unknown as [unknown, { $push: unknown }];
    expect(update.$push).toEqual({
      tableNotices: {
        action: 'CHANGED',
        hour: expect.any(String),
        gmCallReason: 'EXPLANATION',
        game: 99,
      },
    });
  });
});

describe('ButtonCallAssignmentService scheduling', () => {
  const build = () => {
    const m = () => model([]) as never;
    return new ButtonCallAssignmentService(
      m(),
      m(),
      m(),
      m(),
      m(),
      m(),
      m(),
      m(),
      m(),
      { emitButtonCallChanged: jest.fn() } as never,
      model([], null) as never,
      model([]) as never,
      model([]) as never,
      { emit: jest.fn() } as never,
      { findOne: () => ({ lean: async () => null }) } as never,
    );
  };

  it('assigns pending calls once per burst of availability events', async () => {
    const service = build();
    const run = jest
      .spyOn(service, 'assignPendingCalls')
      .mockResolvedValue(undefined);

    service.handleStaffAvailabilityChanged();
    service.handleStaffAvailabilityChanged();
    service.handleStaffAvailabilityChanged();
    await new Promise((resolve) => setImmediate(resolve));

    expect(run).toHaveBeenCalledTimes(1);

    service.handleStaffAvailabilityChanged();
    await new Promise((resolve) => setImmediate(resolve));

    expect(run).toHaveBeenCalledTimes(2);
  });

  it('runs assignments one at a time', async () => {
    const service = build();
    const events: string[] = [];
    let release!: () => void;
    const firstDone = new Promise<void>((resolve) => (release = resolve));
    jest
      .spyOn(service as never, 'assignNow' as never)
      .mockImplementation((async (id: number) => {
        events.push(`start ${id}`);
        if (id === 1) await firstDone;
        events.push(`end ${id}`);
        return null;
      }) as never);

    const first = service.assign(1);
    const second = service.assign(2);
    await new Promise((resolve) => setImmediate(resolve));
    expect(events).toEqual(['start 1']);

    release();
    await Promise.all([first, second]);
    expect(events).toEqual(['start 1', 'end 1', 'start 2', 'end 2']);
  });

  it('keeps assigning after a failed assignment', async () => {
    const service = build();
    jest
      .spyOn(service as never, 'assignNow' as never)
      .mockRejectedValueOnce(new Error('db down') as never)
      .mockResolvedValueOnce(null as never);

    await expect(service.assign(1)).rejects.toThrow('db down');
    await expect(service.assign(2)).resolves.toBeNull();
  });
});

describe('ButtonCallAssignmentService.decline', () => {
  function build(
    callOverrides: Record<string, unknown> = {},
    isAlreadyBusy = false,
    othersOnBreak: string[] = [],
  ) {
    const buttonCallModel = {
      findById: jest.fn(() =>
        query({
          _id: 7,
          type: 'GAMEMASTERCALL',
          assignedTo: 'ali',
          gmCallReason: 'RECOMMENDATION',
          ...callOverrides,
        }),
      ),
      findOneAndUpdate: jest.fn(async () => ({
        _id: 7,
        location: 1,
        declinedBy: ['ali'],
      })),
    };
    const breakModel = {
      exists: jest.fn(async () => (isAlreadyBusy ? { _id: 2 } : null)),
      create: jest.fn(async () => ({})),
      find: jest.fn(() => query(othersOnBreak.map((user) => ({ user })))),
    };
    const websocketGateway = {
      emitButtonCallChanged: jest.fn(),
      emitBreakChanged: jest.fn(),
    };
    const eventEmitter = { emit: jest.fn() };
    const m = () => model([]) as never;
    const service = new ButtonCallAssignmentService(
      buttonCallModel as never,
      m(),
      m(),
      breakModel as never,
      m(),
      m(),
      m(),
      m(),
      m(),
      websocketGateway as never,
      model([], null) as never,
      model([]) as never,
      model([]) as never,
      eventEmitter as never,
      { findOne: () => ({ lean: async () => null }) } as never,
    );
    jest.spyOn(service, 'assign').mockResolvedValue(null);
    return {
      service,
      buttonCallModel,
      breakModel,
      websocketGateway,
      eventEmitter,
    };
  }

  const pushed = (model: { findOneAndUpdate: jest.Mock }) =>
    model.findOneAndUpdate.mock.calls[0][1].$push.assignmentHistory;

  it('records the reason of a decline', async () => {
    const { service, buttonCallModel } = build();

    await service.decline({ _id: 'ali' } as never, 7, {
      reason: DeclineReasonEnum.TAKING_PAYMENT,
    });

    expect(pushed(buttonCallModel)).toMatchObject({
      user: 'ali',
      action: 'declined',
      reason: DeclineReasonEnum.TAKING_PAYMENT,
    });
    expect(pushed(buttonCallModel).note).toBeUndefined();
  });

  it('records the note for "other"', async () => {
    const { service, buttonCallModel } = build();

    await service.decline({ _id: 'ali' } as never, 7, {
      reason: DeclineReasonEnum.OTHER,
      note: '  Depoya gidiyorum ',
    });

    expect(pushed(buttonCallModel)).toMatchObject({
      reason: DeclineReasonEnum.OTHER,
      note: 'Depoya gidiyorum',
    });
  });

  describe('busy state', () => {
    const update = (model: { findOneAndUpdate: jest.Mock }) =>
      model.findOneAndUpdate.mock.calls[0][1];

    it.each([
      DeclineReasonEnum.BREAK,
      DeclineReasonEnum.TAKING_PAYMENT,
      DeclineReasonEnum.WC,
    ])('lets the call come back to them after %s', async (reason) => {
      const { service, buttonCallModel } = build();

      await service.decline({ _id: 'ali' } as never, 7, { reason });

      expect(update(buttonCallModel).$addToSet).toBeUndefined();
    });

    it('never gives the call back after "I don\'t know the game"', async () => {
      const { service, buttonCallModel } = build({ game: 10 });

      await service.decline({ _id: 'ali' } as never, 7, {
        reason: DeclineReasonEnum.DOESNT_KNOW_GAME,
      });

      expect(update(buttonCallModel).$addToSet).toEqual({ declinedBy: 'ali' });
    });

    it('logs it and checks the break warning like any break', async () => {
      const { service, eventEmitter } = build();

      await service.decline({ _id: 'ali' } as never, 7, {
        reason: DeclineReasonEnum.BREAK,
      });

      expect(eventEmitter.emit).toHaveBeenCalledWith(
        'break.busyStateStartedOnDecline',
        {
          breakRecord: expect.objectContaining({
            user: 'ali',
            location: 1,
            type: 'BREAK',
          }),
        },
      );
    });

    it('asks before letting the call go when the cafe would be short', async () => {
      // Nobody else checked in and Ayşe is on a break: too many on a break.
      const { service, buttonCallModel, breakModel } = build({}, false, [
        'ayse',
      ]);

      await expect(
        service.decline({ _id: 'ali' } as never, 7, {
          reason: DeclineReasonEnum.BREAK,
        }),
      ).rejects.toMatchObject({
        response: {
          code: 'BREAK_WARNING_REQUIRED',
          othersOnBreak: ['ayse'],
        },
      });
      expect(buttonCallModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(breakModel.create).not.toHaveBeenCalled();
    });

    it('lets the call go once the break warning is confirmed', async () => {
      const { service, breakModel } = build({}, false, ['ayse']);

      await service.decline({ _id: 'ali' } as never, 7, {
        reason: DeclineReasonEnum.BREAK,
        breakWarningConfirmed: true,
      });

      expect(breakModel.create).toHaveBeenCalled();
    });

    it('passes on a confirmed break warning', async () => {
      const { service, eventEmitter } = build();

      await service.decline({ _id: 'ali' } as never, 7, {
        reason: DeclineReasonEnum.BREAK,
        breakWarningConfirmed: true,
      });

      expect(eventEmitter.emit).toHaveBeenCalledWith(
        'break.busyStateStartedOnDecline',
        expect.objectContaining({ breakWarningConfirmed: true }),
      );
    });

    it('puts the person in the matching busy state', async () => {
      const { service, breakModel, websocketGateway } = build();

      await service.decline({ _id: 'ali' } as never, 7, {
        reason: DeclineReasonEnum.TAKING_PAYMENT,
      });

      expect(breakModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          user: 'ali',
          location: 1,
          type: 'TAKING_PAYMENT',
        }),
      );
      expect(websocketGateway.emitBreakChanged).toHaveBeenCalled();
    });

    it('starts it at the cafe time, not the server time', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-10-11T10:05:00Z'));
      const { service, breakModel } = build();

      await service.decline({ _id: 'ali' } as never, 7, {
        reason: DeclineReasonEnum.RECOMMENDING_GAME,
      });
      jest.useRealTimers();

      expect(breakModel.create).toHaveBeenCalledWith(
        expect.objectContaining({ date: '2026-10-11', startHour: '13:05' }),
      );
    });

    it('keeps the note of "other"', async () => {
      const { service, breakModel } = build();

      await service.decline({ _id: 'ali' } as never, 7, {
        reason: DeclineReasonEnum.OTHER,
        note: ' Depo ',
      });

      expect(breakModel.create).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'OTHER', note: 'Depo' }),
      );
    });

    it('does not start another one when already busy', async () => {
      const { service, breakModel } = build({}, true);

      await service.decline({ _id: 'ali' } as never, 7, {
        reason: DeclineReasonEnum.PREPARING_ORDER,
      });

      expect(breakModel.create).not.toHaveBeenCalled();
    });

    it('is not entered for "I don\'t know the game"', async () => {
      const { service, breakModel } = build({
        gmCallReason: 'EXPLANATION',
        game: 10,
      });

      await service.decline({ _id: 'ali' } as never, 7, {
        reason: DeclineReasonEnum.DOESNT_KNOW_GAME,
      });

      expect(breakModel.exists).not.toHaveBeenCalled();
      expect(breakModel.create).not.toHaveBeenCalled();
    });
  });

  describe("doesn't know the game", () => {
    const update = (model: { findOneAndUpdate: jest.Mock }) =>
      model.findOneAndUpdate.mock.calls[0][1];

    it('uses the game of an explanation call', async () => {
      const { service, buttonCallModel } = build({
        gmCallReason: 'EXPLANATION',
        game: 10,
      });

      await service.decline({ _id: 'ali' } as never, 7, {
        reason: DeclineReasonEnum.DOESNT_KNOW_GAME,
      });

      expect(update(buttonCallModel).$push.assignmentHistory).toMatchObject({
        reason: DeclineReasonEnum.DOESNT_KNOW_GAME,
        game: 10,
      });
      expect(update(buttonCallModel).$set).toBeUndefined();
    });

    it('stores the named game on a call without one', async () => {
      const { service, buttonCallModel } = build({ gmCallReason: 'QUESTION' });

      await service.decline({ _id: 'ali' } as never, 7, {
        reason: DeclineReasonEnum.DOESNT_KNOW_GAME,
        game: 30,
      });

      expect(update(buttonCallModel).$set).toEqual({ game: 30 });
      expect(update(buttonCallModel).$push.assignmentHistory.game).toBe(30);
    });

    it('corrects the game of the call', async () => {
      const { service, buttonCallModel } = build({
        gmCallReason: 'EXPLANATION',
        game: 10,
      });

      await service.decline({ _id: 'ali' } as never, 7, {
        reason: DeclineReasonEnum.DOESNT_KNOW_GAME,
        game: 20,
      });

      expect(update(buttonCallModel).$set).toEqual({ game: 20 });
      expect(update(buttonCallModel).$push.assignmentHistory.game).toBe(20);
    });

    it('asks for the game when the call has none', async () => {
      const { service, buttonCallModel } = build();

      await expect(
        service.decline({ _id: 'ali' } as never, 7, {
          reason: DeclineReasonEnum.DOESNT_KNOW_GAME,
        }),
      ).rejects.toThrow('Select the game the table needs help with');
      expect(buttonCallModel.findOneAndUpdate).not.toHaveBeenCalled();
    });
  });
});

describe('ButtonCallAssignmentService questions', () => {
  function build(gameplay: unknown, availability: string) {
    const tableModel = {
      findOne: jest.fn(() => {
        const q = query(gameplay ? { gameplays: [1] } : null);
        return { ...q, sort: () => q };
      }),
    };
    const m = () => model([]) as never;
    const service = new ButtonCallAssignmentService(
      m(),
      m(),
      m(),
      m(),
      m(),
      m(),
      model(gameplay ? [gameplay] : []) as never,
      m(),
      tableModel as never,
      { emitButtonCallChanged: jest.fn() } as never,
      model([], null) as never,
      model([]) as never,
      model([]) as never,
      { emit: jest.fn() } as never,
      { findOne: () => ({ lean: async () => null }) } as never,
    );
    jest
      .spyOn(service, 'getGameAvailability')
      .mockResolvedValue({ status: availability as never });
    return service;
  }

  const call = (game?: number) => ({
    tableName: '5',
    location: 1,
    date: '2026-10-11',
    gmCallReason: 'QUESTION',
    game,
  });
  const buildRequest = (service: ButtonCallAssignmentService, c: unknown) =>
    (
      service as unknown as { buildRequest: (c: unknown) => Promise<unknown> }
    ).buildRequest(c);

  const activeGameplay = { mentor: 'mert', game: 10, startHour: '12:00' };

  it("asks about the table's game, its explainer first", async () => {
    const service = build(activeGameplay, 'available');

    expect(await buildRequest(service, call())).toEqual({
      reason: 'QUESTION',
      game: 10,
      mentorId: 'mert',
    });
  });

  it('uses the game the table named instead, without the explainer', async () => {
    const service = build(activeGameplay, 'busy');

    expect(await buildRequest(service, call(30))).toEqual({
      reason: 'QUESTION',
      game: 30,
      mentorId: undefined,
    });
  });

  it("returns the table's game", async () => {
    expect(
      await build(activeGameplay, 'available').getTableGame(1, '5'),
    ).toEqual({ game: 10 });
    expect(await build(null, 'available').getTableGame(1, '5')).toEqual({
      game: null,
    });
  });
});

describe('ButtonCallAssignmentService calls of someone who starts explaining', () => {
  const date = '2026-10-21';
  // Ceren explains at table 36 of an activity table made of 26, 27 and 36.
  const activityTable = {
    _id: 85904,
    name: 'Genç Mühendisler',
    type: 'activity',
    tables: ['26', '27', '36'],
  };
  const call = (tableName: string) => ({
    _id: 1,
    tableName,
    assignedTo: 'ceren',
    assignmentHistory: [{ user: 'ceren', action: 'assigned' }],
  });

  function build(callTableName: string, table: unknown, gameplay: unknown) {
    const buttonCallModel = {
      ...model([call(callTableName)]),
      findOneAndUpdate: jest.fn(async () => ({ _id: 1 })),
    };
    const m = () => model([]) as never;
    const service = new ButtonCallAssignmentService(
      buttonCallModel as never,
      m(),
      m(),
      m(),
      m(),
      model([{ user: 'ceren', table: 85904, gameplay: 150341 }]) as never,
      model([], gameplay) as never,
      m(),
      model([], table) as never,
      { emitButtonCallChanged: jest.fn() } as never,
      m(),
      m(),
      m(),
      { emit: jest.fn() } as never,
      { findOne: () => ({ lean: async () => null }) } as never,
    );
    const release = () =>
      (
        service as unknown as {
          releaseCallsOfExplainers: (date: string) => Promise<void>;
        }
      ).releaseCallsOfExplainers(date);
    return { release, buttonCallModel };
  }

  it("releases a call from another of the activity table's tables", async () => {
    const { release, buttonCallModel } = build('26', activityTable, {
      activityTableName: '36',
    });

    await release();

    expect(buttonCallModel.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: 1, assignedTo: 'ceren', finishHour: { $exists: false } },
      expect.objectContaining({
        $unset: { assignedTo: '', assignedHour: '' },
      }),
      { new: true },
    );
  });

  it('keeps the call of the table they explain at', async () => {
    const { release, buttonCallModel } = build('36', activityTable, {
      activityTableName: '36',
    });

    await release();

    expect(buttonCallModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('keeps a call of an ordinary table they explain at', async () => {
    const { release, buttonCallModel } = build(
      '12',
      { _id: 85904, name: '12', type: 'normal', tables: [] },
      null,
    );

    await release();

    expect(buttonCallModel.findOneAndUpdate).not.toHaveBeenCalled();
  });
});

describe('ButtonCallAssignmentService upstairs duty and middleman', () => {
  const date = '2026-11-13';
  const location = 2;

  function build({
    middleman = null as unknown,
    middlemen = [] as unknown[],
    duty = null as unknown,
    users = [] as unknown[],
  }) {
    const middlemanModel = {
      ...model(middlemen, middleman),
      create: jest.fn(async (doc: unknown) => doc),
      exists: jest.fn(async () => null),
      updateOne: jest.fn(async () => ({ modifiedCount: 1 })),
    };
    const userModel = {
      ...model(users),
      exists: jest.fn(async () => ({ _id: 'kadir' })),
    };
    const upstairsDutyModel = {
      ...model([], duty),
      updateOne: jest.fn(async () => ({ modifiedCount: 1 })),
    };
    const service = new ButtonCallAssignmentService(
      model([]) as never,
      model([]) as never,
      userModel as never,
      model([]) as never,
      middlemanModel as never,
      model([]) as never,
      model([]) as never,
      model([]) as never,
      model([]) as never,
      {
        emitButtonCallChanged: jest.fn(),
        emitMiddlemanChanged: jest.fn(),
        emitUpstairsDutyChanged: jest.fn(),
      } as never,
      model([], null) as never,
      model([]) as never,
      upstairsDutyModel as never,
      { emit: jest.fn() } as never,
      { findOne: () => ({ lean: async () => null }) } as never,
    );
    return { service, middlemanModel, upstairsDutyModel };
  }

  const candidate = (userId: string, lastActivity: number) => ({
    userId,
    role: RoleEnum.GAMEMASTER,
    knownGames: new Set<number>(),
    lastActivity,
    gameplayCountToday: 0,
    recentRate: 0,
    isServiceStaff: false,
    tier: 0,
  });

  it("doesn't make the upstairs duty stand in for the middleman", async () => {
    const { service } = build({
      middleman: { _id: 1, user: 'kadir', location, date },
      duty: { user: 'kemal' },
    });
    jest
      .spyOn(service as never, 'someoneElseKnows' as never)
      .mockResolvedValue(false as never);
    const call = { tableName: '24', location, date, declinedBy: [] };
    const request = { game: 148228, reason: 'QUESTION' };

    const onlyDuty = await (service as any).findMiddlemanStandIn(
      call,
      request,
      [candidate('kemal', 0)],
    );
    expect(onlyDuty).toBeUndefined();

    const withOther = await (service as any).findMiddlemanStandIn(
      call,
      request,
      [candidate('kemal', 0), candidate('ceren', 100)],
    );
    expect(withOther.user).toBe('ceren');
  });

  it('has someone stand in when the planned middleman is on the upstairs duty', async () => {
    const { service, middlemanModel } = build({ duty: { user: 'kemal' } });
    const s = service as any;
    jest
      .spyOn(s, 'findGameMastersInCafe')
      .mockResolvedValue(['kemal', 'ceren', 'sarp']);
    jest.spyOn(s, 'ensureMiddlemanPlan').mockResolvedValue('kemal');
    jest
      .spyOn(s, 'findCandidates')
      .mockResolvedValue([candidate('kemal', 0), candidate('ceren', 100)]);
    jest.spyOn(s, 'findRestingMiddlemen').mockResolvedValue(new Set());
    jest.spyOn(s, 'isBusyWithCalls').mockResolvedValue(false);

    await s.startPlannedMiddleman(location, date);

    expect(middlemanModel.create).toHaveBeenCalledWith(
      expect.objectContaining({ user: 'ceren', coveringFor: 'kemal' }),
    );
  });

  describe('the upstairs duty keeps the middle from staying empty', () => {
    const duty = { _id: 7, user: 'kagan' };
    const dutyEnded = expect.objectContaining({
      $set: { finishHour: expect.any(String) },
    });

    const planWithPlannedBusy = (s: any, free: unknown[]) => {
      jest
        .spyOn(s, 'findGameMastersInCafe')
        .mockResolvedValue(['sarp', 'kagan', 'kemal']);
      jest.spyOn(s, 'ensureMiddlemanPlan').mockResolvedValue('sarp');
      jest.spyOn(s, 'findCandidates').mockResolvedValue(free);
      jest.spyOn(s, 'findRestingMiddlemen').mockResolvedValue(new Set());
      jest.spyOn(s, 'isBusyWithCalls').mockResolvedValue(false);
    };

    it('stands in when nobody else is free and leaves the duty', async () => {
      const { service, middlemanModel, upstairsDutyModel } = build({ duty });
      const s = service as any;
      planWithPlannedBusy(s, [candidate('kagan', 0)]);

      await s.startPlannedMiddleman(location, date);

      expect(middlemanModel.create).toHaveBeenCalledWith(
        expect.objectContaining({ user: 'kagan', coveringFor: 'sarp' }),
      );
      expect(upstairsDutyModel.updateOne).toHaveBeenCalledWith(
        { _id: 7, finishHour: { $exists: false } },
        dutyEnded,
      );
    });

    it('stays on duty while someone else is free', async () => {
      const { service, middlemanModel, upstairsDutyModel } = build({ duty });
      const s = service as any;
      planWithPlannedBusy(s, [candidate('kagan', 0), candidate('kemal', 100)]);

      await s.startPlannedMiddleman(location, date);

      expect(middlemanModel.create).toHaveBeenCalledWith(
        expect.objectContaining({ user: 'kemal', coveringFor: 'sarp' }),
      );
      expect(upstairsDutyModel.updateOne).not.toHaveBeenCalled();
    });

    it("doesn't take the middle while busy with a call", async () => {
      const { service, middlemanModel } = build({ duty });
      const s = service as any;
      planWithPlannedBusy(s, [candidate('kagan', 0)]);
      s.isBusyWithCalls.mockImplementation(
        async (userId: string) => userId === 'kagan',
      );

      await s.startPlannedMiddleman(location, date);

      expect(middlemanModel.create).not.toHaveBeenCalled();
    });

    it('becomes the middleman when they are the planned one', async () => {
      const { service, middlemanModel, upstairsDutyModel } = build({
        duty: { _id: 7, user: 'sarp' },
      });
      const s = service as any;
      planWithPlannedBusy(s, [candidate('sarp', 0)]);

      await s.startPlannedMiddleman(location, date);

      expect(middlemanModel.create).toHaveBeenCalledWith(
        expect.not.objectContaining({ coveringFor: expect.anything() }),
      );
      expect(middlemanModel.create).toHaveBeenCalledWith(
        expect.objectContaining({ user: 'sarp' }),
      );
      expect(upstairsDutyModel.updateOne).toHaveBeenCalled();
    });

    it('stands in for a middleman away on a break', async () => {
      const { service, middlemanModel, upstairsDutyModel } = build({
        duty,
        middlemen: [
          { _id: 3, user: 'sarp', location, date, awayOnBreak: 9032 },
        ],
      });
      const s = service as any;
      jest
        .spyOn(s, 'findCandidates')
        .mockResolvedValue([candidate('kagan', 0)]);

      await s.fillFreeMiddlemanRoles(date);

      expect(middlemanModel.create).toHaveBeenCalledWith(
        expect.objectContaining({ user: 'kagan', coveringFor: 'sarp' }),
      );
      expect(upstairsDutyModel.updateOne).toHaveBeenCalledWith(
        { _id: 7, finishHour: { $exists: false } },
        dutyEnded,
      );
    });
  });

  // 2026-11-13 is a Friday (5).
  describe('fixed upstairs duty day', () => {
    const duty = { _id: 7, user: 'utku' };
    const away = [{ _id: 3, user: 'sarp', location, date, awayOnBreak: 9032 }];
    const utku = (weekday: number) => [
      { _id: 'utku', upstairsDutyWeekdays: [weekday] },
    ];

    it.each([
      ['on duty', duty],
      ['before the duty starts', null],
    ])(
      'never stands in for a middleman away, even with nobody else free (%s)',
      async (_name, currentDuty) => {
        const { service, middlemanModel, upstairsDutyModel } = build({
          duty: currentDuty,
          middlemen: away,
          users: utku(5),
        });
        const s = service as any;
        jest
          .spyOn(s, 'findCandidates')
          .mockResolvedValue([candidate('utku', 0)]);

        await s.fillFreeMiddlemanRoles(date);

        expect(middlemanModel.create).not.toHaveBeenCalled();
        expect(middlemanModel.updateOne).not.toHaveBeenCalled();
        expect(upstairsDutyModel.updateOne).not.toHaveBeenCalled();
      },
    );

    it('still stands in on another weekday', async () => {
      const { service, middlemanModel } = build({
        duty,
        middlemen: away,
        users: utku(1),
      });
      const s = service as any;
      jest.spyOn(s, 'findCandidates').mockResolvedValue([candidate('utku', 0)]);

      await s.fillFreeMiddlemanRoles(date);

      expect(middlemanModel.create).toHaveBeenCalledWith(
        expect.objectContaining({ user: 'utku', coveringFor: 'sarp' }),
      );
    });

    it("doesn't start as the middleman when the planned one is busy", async () => {
      const { service, middlemanModel, upstairsDutyModel } = build({
        duty,
        users: utku(5),
      });
      const s = service as any;
      jest
        .spyOn(s, 'findGameMastersInCafe')
        .mockResolvedValue(['sarp', 'utku', 'kemal']);
      jest.spyOn(s, 'ensureMiddlemanPlan').mockResolvedValue('sarp');
      jest.spyOn(s, 'findCandidates').mockResolvedValue([candidate('utku', 0)]);
      jest.spyOn(s, 'findRestingMiddlemen').mockResolvedValue(new Set());
      jest.spyOn(s, 'isBusyWithCalls').mockResolvedValue(false);

      await s.startPlannedMiddleman(location, date);

      expect(middlemanModel.create).not.toHaveBeenCalled();
      expect(upstairsDutyModel.updateOne).not.toHaveBeenCalled();
    });
  });

  describe('last resort', () => {
    const waited = (seconds: number) => new Date(Date.now() - seconds * 1000);
    const explanation = (createdAt: Date, tableName = '5') => ({
      tableName,
      location,
      date,
      declinedBy: [],
      type: 'GAMEMASTERCALL',
      gmCallReason: 'EXPLANATION',
      createdAt,
    });

    function setUp(upstairsTables: number, candidates: string[]) {
      const { service } = build({
        duty: { user: 'kemal' },
        middlemen: [{ user: 'kadir' }],
      });
      const s = service as any;
      jest
        .spyOn(s, 'isUpstairs')
        .mockImplementation(
          async (...args: unknown[]) => Number(args[2]) >= 20,
        );
      jest.spyOn(s, 'countUpstairsTables').mockResolvedValue(upstairsTables);
      jest
        .spyOn(s, 'findCandidates')
        .mockResolvedValue(candidates.map((id) => candidate(id, 0)));
      return s;
    }

    it('gives a downstairs call to the free upstairs duty after 2 minutes, before the middleman', async () => {
      const s = setUp(14, ['kemal', 'kadir']);
      expect(
        await s.pickLastResort(explanation(waited(60)), {}, '20:00:00'),
      ).toBeUndefined();
      expect(
        await s.pickLastResort(explanation(waited(125)), {}, '20:00:00'),
      ).toBe('kemal');
    });

    it('gives it to the middleman when the upstairs duty is not free', async () => {
      const s = setUp(14, ['kadir']);
      expect(
        await s.pickLastResort(explanation(waited(125)), {}, '20:00:00'),
      ).toBe('kadir');
    });

    it('gives it to the upstairs duty right away while upstairs is quiet', async () => {
      const s = setUp(6, ['kemal', 'kadir']);
      expect(
        await s.pickLastResort(explanation(waited(10)), {}, '20:00:00'),
      ).toBe('kemal');
    });

    it('sends the middleman to a waiting upstairs call after 2 minutes', async () => {
      const s = setUp(14, ['kadir']);
      const call = explanation(waited(125), '24');
      expect(await s.pickLastResort(call, {}, '20:00:00')).toBe('kadir');
      expect(
        await s.pickLastResort(
          { ...call, createdAt: waited(90) },
          {},
          '20:00:00',
        ),
      ).toBeUndefined();
    });

    it('gives an upstairs order ready call to the free upstairs duty right away', async () => {
      const s = setUp(14, ['kemal', 'kadir']);
      const call = {
        ...explanation(waited(10), '44'),
        type: 'ORDERREADYCALL',
        gmCallReason: undefined,
        upstairs: true,
      };
      expect(await s.pickLastResort(call, {}, '20:00:00')).toBe('kemal');
    });

    it('never gives a downstairs order ready call or a busy upstairs duty one', async () => {
      const s = setUp(14, ['kadir']);
      const call = {
        ...explanation(waited(125), '44'),
        type: 'ORDERREADYCALL',
        gmCallReason: undefined,
        upstairs: true,
      };
      expect(await s.pickLastResort(call, {}, '20:00:00')).toBeUndefined();
      const both = setUp(14, ['kemal', 'kadir']);
      expect(
        await both.pickLastResort({ ...call, upstairs: false }, {}, '20:00:00'),
      ).toBeUndefined();
    });

    it('gives a downstairs service call to the middleman only after 2 minutes', async () => {
      const s = setUp(14, ['kadir']);
      const call = {
        ...explanation(waited(60)),
        type: 'ORDERCALL',
        gmCallReason: undefined,
      };
      expect(await s.pickLastResort(call, {}, '20:00:00')).toBeUndefined();
      expect(
        await s.pickLastResort(
          { ...call, createdAt: waited(125) },
          {},
          '20:00:00',
        ),
      ).toBe('kadir');
    });
  });
});

describe('ButtonCallAssignmentService game specialist', () => {
  const date = '2026-11-29';
  const location = 2;

  const gm = (id: string, gameCount: number) => ({
    _id: id,
    userGames: Array.from({ length: gameCount }, (_, i) => ({ game: i + 1 })),
  });

  it('marks who knows far more games than the others in the cafe', async () => {
    const users = [gm('kagan', 249), gm('can', 110), gm('sarp', 64)];
    const service = new ButtonCallAssignmentService(
      model([]) as never,
      model(
        users.map((u) => ({ user: u._id, startHour: '10:00:00' })),
      ) as never,
      model(users) as never,
      model([]) as never,
      model([]) as never,
      model([]) as never,
      model([]) as never,
      model([], null) as never,
      model([]) as never,
      { emitButtonCallChanged: jest.fn() } as never,
      model([], null) as never,
      { exists: jest.fn(async () => null) } as never,
      model([]) as never,
      { emit: jest.fn() } as never,
      { findOne: () => ({ lean: async () => null }) } as never,
    );

    const candidates = await service.findCandidates(
      location,
      date,
      '12:00:00',
      [],
    );

    expect(
      Object.fromEntries(candidates.map((c) => [c.userId, c.isGameSpecialist])),
    ).toEqual({ kagan: true, can: false, sarp: false });
  });

  describe('upstairs duty', () => {
    const candidate = (userId: string, isGameSpecialist = false) => ({
      userId,
      role: RoleEnum.GAMEMASTER,
      knownGames: new Set<number>(),
      lastActivity: 0,
      gameplayCountToday: 0,
      recentRate: 0,
      isServiceStaff: false,
      tier: 0,
      isGameSpecialist,
    });

    function build({
      duty = null as unknown,
      free = [] as ReturnType<typeof candidate>[],
      specialists = ['kagan'],
      weekdays = {} as Record<string, number[]>,
      upstairsTables = 8,
    }) {
      const ids = ['kagan', 'can', 'sarp'];
      const upstairsDutyModel = {
        ...model([], duty),
        updateOne: jest.fn(async () => ({ modifiedCount: 1 })),
        create: jest.fn(async (doc: unknown) => doc),
      };
      const userModel = {
        find: jest.fn((filter: { noUpstairsDuty?: boolean }) =>
          query(
            filter.noUpstairsDuty
              ? []
              : ids.map((id) => ({
                  _id: id,
                  upstairsDutyWeekdays: weekdays[id],
                })),
          ),
        ),
      };
      const service = new ButtonCallAssignmentService(
        model([]) as never,
        model([]) as never,
        userModel as never,
        model([]) as never,
        model([]) as never,
        model([]) as never,
        model([]) as never,
        model([]) as never,
        model([]) as never,
        {
          emitButtonCallChanged: jest.fn(),
          emitUpstairsDutyChanged: jest.fn(),
        } as never,
        model([], null) as never,
        model([]) as never,
        upstairsDutyModel as never,
        { emit: jest.fn() } as never,
        { findOne: () => ({ lean: async () => null }) } as never,
      );
      const s = service as any;
      jest
        .spyOn(s, 'findCheckInByUser')
        .mockResolvedValue(new Map(ids.map((id) => [id, '10:00:00'])));
      jest.spyOn(s, 'findShiftSlots').mockResolvedValue({ slots: [] });
      jest.spyOn(s, 'findMiddlemanIds').mockResolvedValue([]);
      jest.spyOn(s, 'countUpstairsTables').mockResolvedValue(upstairsTables);
      jest.spyOn(s, 'findCandidates').mockResolvedValue(free);
      jest
        .spyOn(s, 'findGameSpecialistIds')
        .mockResolvedValue(new Set(specialists));
      jest
        .spyOn(s, 'handleStaffAvailabilityChanged')
        .mockReturnValue(undefined);
      return { s, upstairsDutyModel };
    }

    it('starts with someone other than the game specialist', async () => {
      const { s, upstairsDutyModel } = build({
        free: [candidate('kagan', true), candidate('can')],
      });

      await s.updateUpstairsDuty(location, date);

      expect(upstairsDutyModel.create).toHaveBeenCalledWith(
        expect.objectContaining({ user: 'can' }),
      );
    });

    it('gives it to the game specialist when nobody else is free', async () => {
      const { s, upstairsDutyModel } = build({
        free: [candidate('kagan', true)],
      });

      await s.updateUpstairsDuty(location, date);

      expect(upstairsDutyModel.create).toHaveBeenCalledWith(
        expect.objectContaining({ user: 'kagan' }),
      );
    });

    it('takes it back from the game specialist as soon as someone is free', async () => {
      const { s, upstairsDutyModel } = build({
        duty: { _id: 7, user: 'kagan', startHour: cafeHour(false) },
        free: [candidate('sarp')],
      });

      await s.updateUpstairsDuty(location, date);

      expect(upstairsDutyModel.updateOne).toHaveBeenCalled();
      expect(upstairsDutyModel.create).toHaveBeenCalledWith(
        expect.objectContaining({ user: 'sarp' }),
      );
    });

    it('leaves it with a game specialist who took it themselves', async () => {
      const { s, upstairsDutyModel } = build({
        duty: {
          _id: 7,
          user: 'kagan',
          startHour: '08:00:00',
          takenOver: true,
        },
        free: [candidate('sarp')],
      });

      await s.updateUpstairsDuty(location, date);

      expect(upstairsDutyModel.updateOne).not.toHaveBeenCalled();
      expect(upstairsDutyModel.create).not.toHaveBeenCalled();
    });

    // 2026-11-29 is a Sunday (0).
    describe('fixed upstairs duty day', () => {
      it('starts it on their day even when upstairs is quiet and nobody is free', async () => {
        const { s, upstairsDutyModel } = build({
          weekdays: { sarp: [0] },
          upstairsTables: 0,
        });

        await s.updateUpstairsDuty(location, date);

        expect(upstairsDutyModel.create).toHaveBeenCalledWith(
          expect.objectContaining({ user: 'sarp' }),
        );
      });

      it('takes it over from whoever is on duty', async () => {
        const { s, upstairsDutyModel } = build({
          duty: { _id: 7, user: 'can', startHour: cafeHour(false) },
          weekdays: { sarp: [0] },
        });

        await s.updateUpstairsDuty(location, date);

        expect(upstairsDutyModel.updateOne).toHaveBeenCalled();
        expect(upstairsDutyModel.create).toHaveBeenCalledWith(
          expect.objectContaining({ user: 'sarp' }),
        );
      });

      it('keeps it: no rotation and no end while upstairs is quiet', async () => {
        const { s, upstairsDutyModel } = build({
          duty: { _id: 7, user: 'sarp', startHour: '08:00:00' },
          free: [candidate('can')],
          weekdays: { sarp: [0] },
          upstairsTables: 0,
        });

        await s.updateUpstairsDuty(location, date);

        expect(upstairsDutyModel.updateOne).not.toHaveBeenCalled();
        expect(upstairsDutyModel.create).not.toHaveBeenCalled();
      });

      it('changes nothing on another weekday', async () => {
        const { s, upstairsDutyModel } = build({
          weekdays: { sarp: [1] },
          upstairsTables: 0,
        });

        await s.updateUpstairsDuty(location, date);

        expect(upstairsDutyModel.create).not.toHaveBeenCalled();
      });
    });

    it("doesn't rotate it to the game specialist", async () => {
      const { s, upstairsDutyModel } = build({
        duty: { _id: 7, user: 'can', startHour: '08:00:00' },
        free: [candidate('kagan', true)],
      });

      await s.updateUpstairsDuty(location, date);

      expect(upstairsDutyModel.updateOne).not.toHaveBeenCalled();
      expect(upstairsDutyModel.create).not.toHaveBeenCalled();
    });
  });
});
