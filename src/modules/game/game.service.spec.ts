jest.mock('@shopify/shopify-api/adapters/node', () => ({}), {
  virtual: true,
});

import { ConflictException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ManualGameDto } from './game.dto';
import { GameService, MANUAL_GAME_ID_START } from './game.service';

jest.mock('../websocket/websocket.gateway', () => ({
  AppWebSocketGateway: class AppWebSocketGateway {},
}));

describe('ManualGameDto', () => {
  const errorsFor = (body: object) =>
    validate(plainToInstance(ManualGameDto, body));

  it('accepts a name only', async () => {
    expect(await errorsFor({ name: 'Azul Mini' })).toHaveLength(0);
  });

  it('requires a name', async () => {
    for (const body of [{}, { name: '' }]) {
      const errors = await errorsFor(body);
      expect(errors.map((error) => error.property)).toContain('name');
    }
  });

  it('accepts an https image', async () => {
    expect(
      await errorsFor({
        name: 'Azul Mini',
        image: 'https://res.cloudinary.com/x.png',
      }),
    ).toHaveLength(0);
  });

  it('rejects a non-https image', async () => {
    for (const image of ['http://x.png', 'javascript:alert(1)']) {
      const errors = await errorsFor({ name: 'Azul Mini', image });
      expect(errors.map((error) => error.property)).toContain('image');
    }
  });
});

describe('GameService.addManualGame', () => {
  const setup = (names: string[], largestManualId: number | null) => {
    const findOneChain = {
      sort: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      lean: jest
        .fn()
        .mockResolvedValue(
          largestManualId === null ? null : { _id: largestManualId },
        ),
    };
    // Veritabanındaki regex eşleşmesini taklit eder
    const exists = jest.fn(
      async (filter: { name: { $regex: string; $options: string } }) => {
        const pattern = new RegExp(filter.name.$regex, filter.name.$options);
        return names.some((name) => pattern.test(name)) ? { _id: 1 } : null;
      },
    );
    const gameModel = {
      exists,
      findOne: jest.fn().mockReturnValue(findOneChain),
      create: jest.fn(async (game: object) => game),
    };
    const websocketGateway = { emitGameChanged: jest.fn() };
    const service = new GameService(
      gameModel as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      websocketGateway as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    return { service, gameModel, findOneChain, websocketGateway };
  };

  it('starts at MANUAL_GAME_ID_START when the range is empty', async () => {
    const { service, gameModel, findOneChain } = setup([], null);

    await service.addManualGame({ name: 'Azul Mini' });

    expect(MANUAL_GAME_ID_START).toBe(10_000_000);
    expect(gameModel.findOne).toHaveBeenCalledWith({
      _id: { $gte: MANUAL_GAME_ID_START },
    });
    expect(findOneChain.sort).toHaveBeenCalledWith({ _id: -1 });
    expect(gameModel.create.mock.calls[0][0]).toMatchObject({
      _id: 10_000_000,
    });
  });

  it('continues after the largest manual id', async () => {
    const { service, gameModel } = setup([], 10_000_004);

    await service.addManualGame({ name: 'Azul Mini' });

    expect(gameModel.create.mock.calls[0][0]).toMatchObject({
      _id: 10_000_005,
    });
  });

  it('copies image to thumbnail and defaults expansion', async () => {
    const { service, gameModel } = setup([], null);

    await service.addManualGame({ name: 'X', image: 'https://i.png' });
    await service.addManualGame({ name: 'Y' });

    expect(gameModel.create.mock.calls[0][0]).toEqual({
      _id: 10_000_000,
      name: 'X',
      image: 'https://i.png',
      thumbnail: 'https://i.png',
      expansion: false,
    });
    expect(gameModel.create.mock.calls[1][0]).toMatchObject({
      image: '',
      thumbnail: '',
    });
  });

  it('trims the name', async () => {
    const { service, gameModel } = setup([], null);

    await service.addManualGame({ name: '  Azul Mini  ' });

    expect(gameModel.create.mock.calls[0][0]).toMatchObject({
      name: 'Azul Mini',
    });
  });

  it('rejects a name that matches after normalizing', async () => {
    const { service, gameModel } = setup(['Azul'], null);

    await expect(service.addManualGame({ name: '  azul ' })).rejects.toThrow(
      ConflictException,
    );
    expect(gameModel.create).not.toHaveBeenCalled();
  });

  it('checks the name in the database instead of loading all games', async () => {
    const { service, gameModel } = setup([], null);

    await service.addManualGame({ name: 'Azul Mini' });

    expect(gameModel.exists).toHaveBeenCalledTimes(1);
    expect(gameModel).not.toHaveProperty('find');
  });

  it('rejects a name that differs only in inner whitespace', async () => {
    const { service } = setup(['Azul  Mini'], null);

    await expect(service.addManualGame({ name: 'azul mini' })).rejects.toThrow(
      ConflictException,
    );
  });

  it('treats regex characters in the name literally', async () => {
    const { service, gameModel } = setup(
      ['Ticket.to.Ride', 'Catan (5-6)'],
      null,
    );

    await service.addManualGame({ name: 'Ticket to Ride' });
    await expect(
      service.addManualGame({ name: 'catan (5-6)' }),
    ).rejects.toThrow(ConflictException);
    expect(gameModel.create).toHaveBeenCalledTimes(1);
  });

  it('emits gameChanged after create', async () => {
    const { service, websocketGateway } = setup([], null);

    await service.addManualGame({ name: 'Azul Mini' });

    expect(websocketGateway.emitGameChanged).toHaveBeenCalledTimes(1);
  });
});

describe('GameService.remove', () => {
  const setup = (deletedGame: object | null, modifiedCount: number) => {
    const gameModel = {
      findByIdAndDelete: jest.fn().mockResolvedValue(deletedGame),
    };
    const userModel = {
      updateMany: jest.fn().mockResolvedValue({ modifiedCount }),
    };
    const websocketGateway = {
      emitGameChanged: jest.fn(),
      emitUserChanged: jest.fn(),
    };
    const service = new GameService(
      gameModel as never,
      {} as never,
      {} as never,
      {} as never,
      userModel as never,
      websocketGateway as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    return { service, gameModel, userModel, websocketGateway };
  };

  it('removes the deleted game from users known games', async () => {
    const { service, userModel, websocketGateway } = setup({ _id: 42 }, 3);

    await service.remove(42);

    expect(userModel.updateMany).toHaveBeenCalledWith(
      { 'userGames.game': 42 },
      { $pull: { userGames: { game: 42 } } },
    );
    expect(websocketGateway.emitUserChanged).toHaveBeenCalledTimes(1);
    expect(websocketGateway.emitGameChanged).toHaveBeenCalledTimes(1);
  });

  it('does not emit userChanged when no user knew the game', async () => {
    const { service, websocketGateway } = setup({ _id: 42 }, 0);

    await service.remove(42);

    expect(websocketGateway.emitUserChanged).not.toHaveBeenCalled();
  });

  it('does not touch users when the game does not exist', async () => {
    const { service, userModel, websocketGateway } = setup(null, 0);

    expect(await service.remove(42)).toBeNull();
    expect(userModel.updateMany).not.toHaveBeenCalled();
    expect(websocketGateway.emitUserChanged).not.toHaveBeenCalled();
  });
});

// Panel oyunu BGG numarasıyla ekler: oyunun numarası BGG numarasıdır. BGG verisi (ve MeepLeo)
// bggId bağlantısından okunduğu için bağlantı da aynı numarayla kurulur.
describe('GameService.addGameByDetails', () => {
  it('links the game to its BGG data by its BGG number', async () => {
    const gameModel = { create: jest.fn(async (game: object) => game) };
    const websocketGateway = { emitGameChanged: jest.fn() };
    const service = new GameService(
      gameModel as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      websocketGateway as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await service.addGameByDetails({
      _id: 454103,
      name: 'Magical Athlete',
      image: '',
      thumbnail: '',
      expansion: false,
    });

    expect(gameModel.create).toHaveBeenCalledWith(
      expect.objectContaining({ _id: 454103, bggId: 454103 }),
    );
    expect(websocketGateway.emitGameChanged).toHaveBeenCalledTimes(1);
  });
});

describe('GameService.getWhereabouts', () => {
  const chain = (rows: unknown) => {
    const q: Record<string, unknown> = {};
    for (const method of ['select', 'sort']) q[method] = () => q;
    q.lean = async () => rows;
    return q;
  };

  function build({
    game = { _id: 178900, name: 'Codenames', locations: [2] } as unknown,
    boxes = [] as unknown[],
    tables = [] as unknown[],
    gameplays = [] as unknown[],
    inventoryLocations = [] as unknown[],
  }) {
    const gameplayModel = { find: jest.fn(() => chain(gameplays)) };
    const service = new GameService(
      { findById: jest.fn(() => chain(game)) } as never,
      gameplayModel as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { find: jest.fn(() => chain(tables)) } as never,
      { find: jest.fn(() => chain(boxes)) } as never,
      { find: jest.fn(() => chain(inventoryLocations)) } as never,
    );
    return { service, gameplayModel };
  }

  it('counts inventory boxes as copies and lists the tables playing them', async () => {
    const { service, gameplayModel } = build({
      boxes: [{ location: 1 }, { location: 1 }, { location: 1 }],
      inventoryLocations: [{ _id: 1, name: 'Neorama' }],
      tables: [
        { name: 'A.B.', gameplays: [10, 11] },
        { name: '5', gameplays: [12] },
      ],
      gameplays: [
        { _id: 10, startHour: '17:58', mentor: 'dv', activityTableName: '34' },
        {
          _id: 11,
          startHour: '18:20',
          mentor: 'kadir',
          activityTableName: '21',
        },
      ],
    });

    const result = await service.getWhereabouts(178900, 2);

    expect(gameplayModel.find).toHaveBeenCalledWith({
      _id: { $in: [10, 11, 12] },
      game: 178900,
      finishHour: { $exists: false },
    });
    expect(result).toMatchObject({
      copies: 3,
      fromInventory: true,
      boxesByLocation: [{ name: 'Neorama', count: 3 }],
      free: 1,
    });
    expect(result.playing.map((p) => p.activityTableName)).toEqual([
      '34',
      '21',
    ]);
    expect(result.playing[0].tableName).toBe('A.B.');
  });

  it('counts a library game without inventory boxes as one copy', async () => {
    const { service } = build({
      tables: [{ name: '9', gameplays: [20] }],
      gameplays: [{ _id: 20, startHour: '20:01', mentor: 'sarp' }],
    });

    const result = await service.getWhereabouts(178900, 2);

    expect(result).toMatchObject({ copies: 1, fromInventory: false, free: 0 });
  });

  it('never shows fewer than zero free copies', async () => {
    const { service } = build({
      game: { _id: 1, name: 'X', locations: [] },
      tables: [{ name: '9', gameplays: [20] }],
      gameplays: [{ _id: 20, startHour: '20:01' }],
    });

    const result = await service.getWhereabouts(1, 2);

    expect(result).toMatchObject({ copies: 0, free: 0 });
  });
});
