import {
  ConflictException,
  forwardRef,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, UpdateQuery } from 'mongoose';
import { mapGames } from 'src/lib/mappers';
import { getItems } from 'src/lib/mongo';
import { getGameDetails } from '../../lib/bgg';
import { BackInStockService } from '../back-in-stock/back-in-stock.service';
import { cafeToday } from 'src/utils/cafeTime';
import { Gameplay } from '../gameplay/gameplay.schema';
import { InventoryBox, InventoryLocation } from '../inventory/inventory.schema';
import { RedisKeys } from '../redis/redis.dto';
import { RedisService } from '../redis/redis.service';
import { Table } from '../table/table.schema';
import { User } from '../user/user.schema';
import { AppWebSocketGateway } from '../websocket/websocket.gateway';
import { BggGame } from './bgg-game.schema';
import { GameDto, ManualGameDto } from './game.dto';
import { Game } from './game.schema';
import { RequestGameDto } from './requested-game.dto';
import { RequestedGame } from './requested-game.schema';

// Elle eklenen oyunların ID aralığı: BGG oyun ID'leri ~480 bin, baskı ID'leri
// ~805 bin civarında; bu aralığa yıllarca ulaşmazlar ve çakışma olmaz
export const MANUAL_GAME_ID_START = 10_000_000;

@Injectable()
export class GameService {
  constructor(
    @InjectModel(Game.name)
    private gameModel: Model<Game>,
    @InjectModel(Gameplay.name)
    private gameplayModel: Model<Gameplay>,
    @InjectModel('BggGame')
    private bggGameModel: Model<BggGame>,
    @InjectModel(RequestedGame.name)
    private requestedGameModel: Model<RequestedGame>,
    @InjectModel(User.name)
    private userModel: Model<User>,
    private readonly websocketGateway: AppWebSocketGateway,
    private readonly redisService: RedisService,
    @Inject(forwardRef(() => BackInStockService))
    private readonly backInStockService: BackInStockService,
    @InjectModel(Table.name)
    private tableModel: Model<Table>,
    @InjectModel(InventoryBox.name)
    private inventoryBoxModel: Model<InventoryBox>,
    @InjectModel(InventoryLocation.name)
    private inventoryLocationModel: Model<InventoryLocation>,
  ) {}

  // Copies come from the inventory (active boxes) when the game has any
  // there; otherwise a game in the cafe's library counts as one copy.
  // A copy is in play while a gameplay of it on an open table today has
  // not finished.
  async getWhereabouts(gameId: number, location: number) {
    const date = cafeToday();
    const [game, boxes, openTables] = await Promise.all([
      this.gameModel.findById(gameId).select('name thumbnail locations').lean(),
      this.inventoryBoxModel
        .find({ game: gameId, active: true })
        .select('location')
        .lean(),
      this.tableModel
        .find({ date, location, finishHour: { $exists: false } })
        .select('name gameplays')
        .lean(),
    ]);
    if (!game) {
      throw new HttpException('Game not found', HttpStatus.NOT_FOUND);
    }
    const tableByGameplay = new Map<number, string>();
    for (const table of openTables) {
      for (const gameplay of (table.gameplays ?? []) as unknown as number[]) {
        tableByGameplay.set(Number(gameplay), table.name);
      }
    }
    const gameplays = await this.gameplayModel
      .find({
        _id: { $in: [...tableByGameplay.keys()] },
        game: gameId,
        finishHour: { $exists: false },
      })
      .select('startHour mentor playerCount activityTableName')
      .sort({ startHour: 1 })
      .lean();
    const playing = gameplays.map((gameplay) => ({
      tableName: tableByGameplay.get(Number(gameplay._id)),
      activityTableName: gameplay.activityTableName,
      startHour: gameplay.startHour,
      mentor: gameplay.mentor as unknown as string,
      playerCount: gameplay.playerCount,
    }));

    const inLibrary = (game.locations ?? []).includes(location);
    let boxesByLocation: { name: string; count: number }[] = [];
    if (boxes.length > 0) {
      const counts = new Map<number, number>();
      for (const box of boxes) {
        counts.set(box.location, (counts.get(box.location) ?? 0) + 1);
      }
      const locations = await this.inventoryLocationModel
        .find({ _id: { $in: [...counts.keys()] } })
        .select('name')
        .lean();
      const nameById = new Map(locations.map((l) => [Number(l._id), l.name]));
      boxesByLocation = [...counts.entries()].map(([id, count]) => ({
        name: nameById.get(id) ?? String(id),
        count,
      }));
    }
    const copies = boxes.length > 0 ? boxes.length : inLibrary ? 1 : 0;
    return {
      game: { _id: game._id, name: game.name, thumbnail: game.thumbnail },
      copies,
      fromInventory: boxes.length > 0,
      boxesByLocation,
      playing,
      free: Math.max(copies - playing.length, 0),
    };
  }

  private normalizeGameName(name: string) {
    return name.toLocaleLowerCase('tr-TR').replace(/\s+/g, ' ').trim();
  }

  private escapeRegex(text: string) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  getGames() {
    return this.gameModel.find();
  }

  getGamesWithBgg() {
    return this.gameModel.find().populate('bggId');
  }

  async findAllGamesSortedByGameplayCount(
    startDate?: string,
    endDate?: string,
  ) {
    const gameplayMatch: Record<string, unknown> = {
      $expr: {
        $eq: ['$game', '$$gameId'],
      },
    };
    if (startDate || endDate) {
      const dateFilter: Record<string, string> = {};
      if (startDate) dateFilter.$gte = startDate;
      if (endDate) dateFilter.$lte = endDate;
      gameplayMatch.date = dateFilter;
    }

    return this.gameModel
      .aggregate([
        {
          $lookup: {
            from: this.gameplayModel.collection.name,
            let: {
              gameId: '$_id',
            },
            pipeline: [
              {
                $match: gameplayMatch,
              },
              {
                $count: 'count',
              },
            ],
            as: 'gameplayStats',
          },
        },
        {
          $lookup: {
            from: 'users',
            let: {
              gameId: '$_id',
            },
            pipeline: [
              {
                $match: {
                  active: true,
                  $expr: {
                    $in: ['$$gameId', '$userGames.game'],
                  },
                },
              },
              {
                $count: 'count',
              },
            ],
            as: 'knownUserStats',
          },
        },
        {
          $addFields: {
            gameplayCount: {
              $ifNull: [
                {
                  $arrayElemAt: ['$gameplayStats.count', 0],
                },
                0,
              ],
            },
            knownUserCount: {
              $ifNull: [
                {
                  $arrayElemAt: ['$knownUserStats.count', 0],
                },
                0,
              ],
            },
          },
        },
        {
          $project: {
            gameplayStats: 0,
            knownUserStats: 0,
          },
        },
        {
          $sort: {
            gameplayCount: -1,
            name: 1,
          },
        },
      ])
      .exec();
  }

  async getGamesMinimal() {
    try {
      const redisGamesMinimal = await this.redisService.get(
        RedisKeys.GamesMinimal,
      );
      if (redisGamesMinimal) {
        return redisGamesMinimal;
      }
    } catch (error) {
      console.error('Failed to retrieve minimal games from Redis:', error);
    }

    try {
      const gamesMinimal = await this.gameModel
        .find()
        .select('_id name')
        .exec();

      if (gamesMinimal.length > 0) {
        await this.redisService.set(RedisKeys.GamesMinimal, gamesMinimal);
      }
      return gamesMinimal;
    } catch (error) {
      console.error('Failed to retrieve minimal games from database:', error);
      throw new HttpException(
        'Could not retrieve minimal games',
        HttpStatus.NOT_FOUND,
      );
    }
  }

  getGameById(gameId: number) {
    return this.gameModel.findById(gameId);
  }

  async getGameDetails(gameId: number) {
    return getGameDetails(gameId);
  }

  async addGame(gameId: number) {
    const gameDetails = await getGameDetails(gameId);
    this.websocketGateway.emitGameChanged();
    return this.gameModel.create(gameDetails);
  }

  // Oyunun numarası BGG numarasıdır; BGG verisi (oyun önerileri, MeepLeo) bggId'den okunur.
  async addGameByDetails(gameDetails: GameDto) {
    const game = await this.gameModel.create({
      ...gameDetails,
      bggId: gameDetails._id,
    });
    this.websocketGateway.emitGameChanged();
    return game;
  }

  async addManualGame({ name, image, expansion }: ManualGameDto) {
    const trimmedName = name.trim();
    // Büyük-küçük harf ve kelime arası boşluk farkı aynı oyun sayılır
    const namePattern = trimmedName
      .split(/\s+/)
      .map((word) => this.escapeRegex(word))
      .join(String.raw`\s+`);
    const sameNameGame = await this.gameModel.exists({
      name: { $regex: String.raw`^\s*${namePattern}\s*$`, $options: 'i' },
    });
    if (sameNameGame) {
      throw new ConflictException('Game with this name already exists');
    }

    const largestManualGame = await this.gameModel
      .findOne({ _id: { $gte: MANUAL_GAME_ID_START } })
      .sort({ _id: -1 })
      .select('_id')
      .lean();
    const game = await this.gameModel.create({
      _id: largestManualGame ? largestManualGame._id + 1 : MANUAL_GAME_ID_START,
      name: trimmedName,
      image: image ?? '',
      thumbnail: image ?? '',
      expansion: expansion ?? false,
    });
    await this.websocketGateway.emitGameChanged();
    return game;
  }

  async update(id: number, gameDetails: UpdateQuery<Game>) {
    const game = await this.gameModel.findByIdAndUpdate(id, gameDetails, {
      new: true,
    });
    this.websocketGateway.emitGameChanged();
    return game;
  }

  async remove(id: number) {
    const game = await this.gameModel.findByIdAndDelete(id);
    if (game) {
      // Silinen oyun, onu bilen kullanıcıların "bildiğim oyunlar" listesinden de çıkar
      const { modifiedCount } = await this.userModel.updateMany(
        { 'userGames.game': id },
        { $pull: { userGames: { game: id } } },
      );
      if (modifiedCount > 0) {
        await this.websocketGateway.emitUserChanged();
      }
    }
    this.websocketGateway.emitGameChanged();
    return game;
  }

  async migrateGames() {
    const games = await getItems('games');
    const mappedGames = mapGames(games);
    this.gameModel.insertMany(mappedGames);
  }

  async getBggGamesOnly() {
    return this.bggGameModel.find();
  }
  async getBggGamesAutocompleteOptions() {
    const games = await this.bggGameModel.find().select('name -_id').lean();
    return games.map((game) => ({ value: game.name }));
  }

  async getRequestedGames(status?: string) {
    const filter = status ? { status } : {};

    return this.requestedGameModel
      .find(filter)
      .sort({ totalRequestCount: -1, updatedAt: -1 })
      .lean();
  }

  async adjustRequestedGameStatuses() {
    const result = await this.requestedGameModel.updateMany(
      {
        $or: [{ status: { $exists: false } }, { status: null }],
      },
      {
        $set: { status: 'requested' },
      },
    );

    return {
      matchedCount: result.matchedCount,
      modifiedCount: result.modifiedCount,
    };
  }

  async updateRequestedGame(id: string, updates: UpdateQuery<RequestedGame>) {
    return this.requestedGameModel.findByIdAndUpdate(id, updates, {
      new: true,
      runValidators: true,
    });
  }

  async requestGame(requestGameDto: RequestGameDto) {
    const email = requestGameDto.email.trim().toLocaleLowerCase('en-US');
    const name = requestGameDto.name.trim();
    const matchedBggGame = await this.bggGameModel
      .findOne({
        name: {
          $regex: `^${this.escapeRegex(name)}$`,
          $options: 'i',
        },
      })
      .select('_id name')
      .lean();

    const matchedBggGameId = matchedBggGame
      ? Number(matchedBggGame._id)
      : undefined;
    const canonicalName = matchedBggGame?.name ?? name;
    const normalizedName = this.normalizeGameName(canonicalName);

    let requestedGame = await this.requestedGameModel.findOne(
      matchedBggGameId
        ? { $or: [{ normalizedName }, { bggGameId: matchedBggGameId }] }
        : { normalizedName },
    );

    if (!requestedGame) {
      const created = await this.requestedGameModel.create({
        name: canonicalName,
        normalizedName,
        bggGameId: matchedBggGameId,
        totalRequestCount: 1,
        requestList: [{ email, requestedAt: new Date() }],
      });

      return {
        status: 'created',
        totalRequestCount: created.totalRequestCount,
        requestListCount: created.requestList.length,
        game: created,
      };
    }

    const alreadyRequested = requestedGame.requestList.some(
      (request) => request.email === email,
    );

    if (alreadyRequested) {
      throw new ConflictException('This email has already requested this game');
    }

    const updateResult = await this.requestedGameModel.updateOne(
      {
        _id: requestedGame._id,
        'requestList.email': { $ne: email },
      },
      {
        $push: {
          requestList: {
            email,
            requestedAt: new Date(),
          },
        },
        $inc: { totalRequestCount: 1 },
      },
    );

    if (updateResult.modifiedCount === 0) {
      throw new ConflictException('This email has already requested this game');
    }

    requestedGame = await this.requestedGameModel.findById(requestedGame._id);

    return {
      status: 'updated',
      totalRequestCount: requestedGame?.totalRequestCount ?? 0,
      requestListCount: requestedGame?.requestList.length ?? 0,
      game: requestedGame,
    };
  }
}
