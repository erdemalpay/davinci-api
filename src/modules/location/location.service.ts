import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, UpdateQuery } from 'mongoose';
import { RedisKeys } from '../redis/redis.dto';
import { RedisService } from '../redis/redis.service';
import { User } from '../user/user.schema';
import { AppWebSocketGateway } from '../websocket/websocket.gateway';
import { CreateStockLocationDto } from './dto/create-location.dto';
import { Location } from './location.schema';
@Injectable()
export class LocationService {
  private readonly logger = new Logger(LocationService.name);

  constructor(
    @InjectModel(Location.name) private locationModel: Model<Location>,
    private readonly websocketGateway: AppWebSocketGateway,
    private readonly redisService: RedisService,
  ) {}

  create(user: User, createLocationDto: CreateStockLocationDto) {
    const location = this.locationModel.create(createLocationDto);
    this.websocketGateway.emitLocationChanged();
    return location;
  }

  async findStoreLocations() {
    try {
      const redisLocations = await this.redisService.get(RedisKeys.Locations);
      if (redisLocations) {
        return redisLocations;
      }
    } catch (error) {
      this.logger.error(
        'Failed to retrieve store locations from Redis:',
        error,
      );
    }

    try {
      const locations = await this.locationModel
        .find({ type: { $in: [1] } })
        .exec();

      if (locations.length > 0) {
        await this.redisService.set(RedisKeys.Locations, locations);
      }
      return locations;
    } catch (error) {
      this.logger.error(
        'Failed to retrieve store locations from database:',
        error,
      );
      throw new HttpException(
        'Could not retrieve store locations',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async findOrdersSummaryLocations() {
    try {
      const locations = await this.locationModel
        .find({ seenInOrdersSummaryPage: true })
        .exec();
      return locations;
    } catch (error) {
      this.logger.error(
        'Failed to retrieve orders summary locations from database:',
        error,
      );
      throw new HttpException(
        'Could not retrieve orders summary locations',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }
  findStockLocations() {
    return this.locationModel.find({ type: { $in: [2] } });
  }
  findSellLocations() {
    return this.locationModel.find({ type: { $in: [1, 3] } });
  }
  async findAllLocations() {
    try {
      const redisAllLocations = await this.redisService.get(
        RedisKeys.AllLocations,
      );
      if (redisAllLocations) {
        return redisAllLocations;
      }
    } catch (error) {
      this.logger.error('Failed to retrieve all locations from Redis:', error);
    }

    try {
      const allLocations = await this.locationModel.find().exec();

      if (allLocations.length > 0) {
        await this.redisService.set(RedisKeys.AllLocations, allLocations);
      }
      return allLocations;
    } catch (error) {
      this.logger.error(
        'Failed to retrieve all locations from database:',
        error,
      );
      throw new HttpException(
        'Could not retrieve all locations',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }
  async findByName(name: string) {
    const location = await this.locationModel.findOne({ name: name });
    return location;
  }

  async findByIkasId(id: string) {
    const location = await this.locationModel.findOne({ ikasId: id });
    return location;
  }

  async findByShopifyId(shopifyId: string) {
    const location = await this.locationModel.findOne({ shopifyId });
    return location;
  }

  async findLocationById(id: number) {
    const location = await this.locationModel.findOne({ _id: id });
    return location;
  }

  async searchLocationIds(search: string) {
    const searchLocationIds = await this.locationModel
      .find({ name: { $regex: new RegExp(search, 'i') } })
      .select('_id')
      .then((docs) => docs.map((doc) => doc._id));
    return searchLocationIds;
  }

  async updateLocation(user: User, id: number, updates: UpdateQuery<Location>) {
    // in case if someone try to update from postman or something
    if (updates?.type) {
      delete updates.type;
    }
    if (updates?.isArchived === true) {
      await this.assertCanBeArchived(id);
    }
    const location = await this.locationModel.findByIdAndUpdate(id, updates, {
      new: true,
    });
    this.websocketGateway.emitLocationChanged();
    return location;
  }

  // Archived locations disappear from the pickers, so stock left in one would
  // be stranded there. Stores and online are never archived.
  private async assertCanBeArchived(id: number) {
    const location = await this.locationModel.findById(id);
    if (!location) {
      throw new HttpException('Location not found', HttpStatus.NOT_FOUND);
    }
    if (location.type.some((type) => type !== 2)) {
      throw new HttpException(
        'Only stock locations can be archived',
        HttpStatus.BAD_REQUEST,
      );
    }
    const stockLeft = await this.locationModel.db
      .collection('stocks')
      .findOne({ location: Number(id), quantity: { $ne: 0 } });
    if (stockLeft) {
      throw new HttpException(
        'Location still has stock, transfer it before archiving',
        HttpStatus.BAD_REQUEST,
      );
    }
    const usedAsFallback = await this.locationModel.exists({
      fallbackStockLocation: Number(id),
    });
    if (usedAsFallback) {
      throw new HttpException(
        'Location is the fallback of another location',
        HttpStatus.BAD_REQUEST,
      );
    }
  }

  async updateLocationOrder(id: number, newOrder: number) {
    if (newOrder === undefined || newOrder === null || typeof newOrder !== 'number') {
      throw new HttpException('Invalid new order value', HttpStatus.BAD_REQUEST);
    }
    const location = await this.locationModel.findById(id);
    if (!location) {
      throw new HttpException('Location not found', HttpStatus.NOT_FOUND);
    }
    const currentOrder = location.order;
    if (currentOrder === newOrder) return;
    if (currentOrder === undefined || currentOrder === null) {
      const conflict = await this.locationModel.findOne({
        order: newOrder,
        _id: { $ne: id },
      });
      if (conflict) {
        await this.locationModel.updateMany(
          { _id: { $ne: id }, order: { $gte: newOrder } },
          { $inc: { order: 1 } },
        );
      }
    } else if (currentOrder < newOrder) {
      await this.locationModel.updateMany(
        { _id: { $ne: id }, order: { $gt: currentOrder, $lte: newOrder } },
        { $inc: { order: -1 } },
      );
    } else {
      await this.locationModel.updateMany(
        { _id: { $ne: id }, order: { $gte: newOrder, $lt: currentOrder } },
        { $inc: { order: 1 } },
      );
    }
    await this.locationModel.findByIdAndUpdate(id, { order: newOrder });
    this.websocketGateway.emitLocationChanged();
  }

  async createStockLocation(
    user: User,
    createStockLocationDto: CreateStockLocationDto,
  ) {
    const location = await this.locationModel.create({
      ...createStockLocationDto,
      type: [2],
      active: true,
    });
    this.websocketGateway.emitLocationChanged();
    return location;
  }

  // Fuarın hem stoğu hem satışı kendi lokasyonunda durur; masa siparişlerinde seçilmez
  async createFairLocation(name: string) {
    const location = await this.locationModel.create({
      name,
      type: [2, 3],
      active: true,
      isVisibleInOrder: false,
      isVisibleInBaseQuantity: false,
    });
    await this.websocketGateway.emitLocationChanged();
    return location;
  }

  // Arşivlenmiş (bitmiş ya da silinmiş fuar gibi) lokasyonun adı yeniden kullanılabilir
  isNameInUse(name: string, exceptId?: number) {
    return this.locationModel.exists({
      name,
      isArchived: { $ne: true },
      _id: { $ne: exceptId },
    });
  }

  // Biten ya da silinen fuarın lokasyonu stok ekranlarından kalkar; gelirde ve
  // stok geçmişinde adı görünmeye devam etsin diye silinmez, arşivlenir
  async archiveFairLocation(id: number) {
    await this.locationModel.findByIdAndUpdate(id, { isArchived: true });
    await this.websocketGateway.emitLocationChanged();
  }
}
