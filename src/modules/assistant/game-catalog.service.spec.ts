import { RedisKeys } from '../redis/redis.dto';
import { GameCatalogService } from './game-catalog.service';

jest.mock('../shopify/shopify.service', () => ({
  ShopifyService: class ShopifyService {},
}));
jest.mock('../game/game.service', () => ({
  GameService: class GameService {},
}));

const websiteGame = {
  _id: 13,
  name: 'Catan',
  locations: [2],
  bggId: { PlayersMin: 3, PlayersMax: 4, PlayTimeMin: 60, AvgWeight: 2.28 },
};

describe('GameCatalogService.getCatalog', () => {
  const setup = (cached: unknown) => {
    const redisService = {
      get: jest.fn().mockResolvedValue(cached),
      set: jest.fn().mockResolvedValue('OK'),
    };
    const shopifyService = {
      getGamesForWebSite: jest.fn().mockResolvedValue([websiteGame]),
    };
    const gameService = {
      findAllGamesSortedByGameplayCount: jest
        .fn()
        .mockResolvedValue([{ _id: 13, gameplayCount: 1930 }]),
    };
    const service = new GameCatalogService(
      redisService as never,
      shopifyService as never,
      gameService as never,
    );
    return { service, redisService, shopifyService };
  };

  const cachedAt = (ageSeconds: number) => ({
    builtAt: Date.now() - ageSeconds * 1000,
    games: [{ id: 1 }],
  });

  it('returns a fresh cached catalog without loading games', async () => {
    const { service, shopifyService } = setup(cachedAt(60));

    expect(await service.getCatalog()).toEqual([{ id: 1 }]);
    expect(shopifyService.getGamesForWebSite).not.toHaveBeenCalled();
  });

  it('answers with the old catalog at once and refreshes it in the background', async () => {
    const { service, redisService, shopifyService } = setup(cachedAt(3600));
    let finishLoading: (games: unknown[]) => void = () => undefined;
    shopifyService.getGamesForWebSite.mockReturnValue(
      new Promise((resolve) => (finishLoading = resolve)),
    );

    expect(await service.getCatalog()).toEqual([{ id: 1 }]);
    expect(await service.getCatalog()).toEqual([{ id: 1 }]);
    expect(shopifyService.getGamesForWebSite).toHaveBeenCalledTimes(1);

    finishLoading([websiteGame]);
    await new Promise(setImmediate);
    expect(redisService.set.mock.calls[0][1].games[0].id).toBe(13);
  });

  it('keeps answering when the background refresh fails', async () => {
    const { service, shopifyService } = setup(cachedAt(3600));
    shopifyService.getGamesForWebSite.mockRejectedValue(new Error('shopify'));

    expect(await service.getCatalog()).toEqual([{ id: 1 }]);
    await new Promise(setImmediate);
  });

  it('builds the catalog with popularity and caches it', async () => {
    const { service, redisService } = setup(null);

    const catalog = await service.getCatalog();

    expect(catalog).toHaveLength(1);
    expect(catalog[0]).toMatchObject({ id: 13, popularity: 1930 });
    expect(redisService.set).toHaveBeenCalledWith(
      RedisKeys.AssistantCatalog,
      { builtAt: expect.any(Number), games: catalog },
      24 * 60 * 60,
    );
  });
});
