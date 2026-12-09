import { Injectable, Logger } from '@nestjs/common';
import * as moment from 'moment-timezone';
import { GameService } from '../game/game.service';
import { RedisKeys } from '../redis/redis.dto';
import { RedisService } from '../redis/redis.service';
import { ShopifyService } from '../shopify/shopify.service';
import { ASSISTANT_LIMITS } from './assistant.constants';
import { CatalogGame, toCatalogGame, WebsiteGame } from './game-catalog';

interface CachedCatalog {
  builtAt: number;
  games: CatalogGame[];
}

@Injectable()
export class GameCatalogService {
  private readonly logger = new Logger(GameCatalogService.name);
  private refreshing?: Promise<CatalogGame[]>;

  constructor(
    private readonly redisService: RedisService,
    private readonly shopifyService: ShopifyService,
    private readonly gameService: GameService,
  ) {}

  // Katalogu kurmak Shopify yüzünden ~10 sn sürebilir. Eskiyen katalogla hemen cevap
  // verilir, yenisi arkada hazırlanır; müşteri yalnızca önbellek boşken bekler.
  async getCatalog(): Promise<CatalogGame[]> {
    const cached = await this.readCache();
    if (!cached) return this.refresh();

    const ageMs = Date.now() - cached.builtAt;
    if (ageMs > ASSISTANT_LIMITS.catalogFreshSeconds * 1000) {
      this.refresh().catch((error) =>
        this.logger.warn(`Failed to refresh catalog: ${error?.message}`),
      );
    }
    return cached.games;
  }

  private async readCache(): Promise<CachedCatalog | null> {
    try {
      return await this.redisService.get(RedisKeys.AssistantCatalog);
    } catch (error) {
      this.logger.warn(`Failed to read catalog from Redis: ${error?.message}`);
      return null;
    }
  }

  // Aynı anda gelen istekler tek yenilemeyi paylaşır.
  private refresh(): Promise<CatalogGame[]> {
    this.refreshing ??= this.build().finally(() => {
      this.refreshing = undefined;
    });
    return this.refreshing;
  }

  private async build(): Promise<CatalogGame[]> {
    const startDate = moment
      .tz('Europe/Istanbul')
      .subtract(ASSISTANT_LIMITS.popularityWindowDays, 'day')
      .format('YYYY-MM-DD');
    const [games, popular] = await Promise.all([
      this.shopifyService.getGamesForWebSite() as Promise<WebsiteGame[]>,
      this.gameService.findAllGamesSortedByGameplayCount(startDate) as Promise<
        { _id: number; gameplayCount: number }[]
      >,
    ]);
    const popularity = new Map(popular.map((g) => [g._id, g.gameplayCount]));
    const catalog = games
      .map((g) => toCatalogGame(g, popularity.get(g._id) ?? 0))
      .filter((g): g is CatalogGame => g !== null);

    try {
      await this.redisService.set(
        RedisKeys.AssistantCatalog,
        { builtAt: Date.now(), games: catalog },
        ASSISTANT_LIMITS.catalogCacheSeconds,
      );
    } catch (error) {
      this.logger.warn(`Failed to cache catalog in Redis: ${error?.message}`);
    }
    return catalog;
  }
}
