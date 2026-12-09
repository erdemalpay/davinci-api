import {
  forwardRef,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { format } from 'date-fns';
import { Model, UpdateQuery } from 'mongoose';
import { usernamify } from 'src/utils/usernamify';
import { StockHistoryStatusEnum } from '../accounting/accounting.dto';
import { ActivityType } from '../activity/activity.dto';
import { ActivityService } from '../activity/activity.service';
import { TriggerType } from '../customer-popup/customer-popup.schema';
import { CustomerPopupService } from '../customer-popup/customer-popup.service';
import { NotificationEventType } from '../notification/notification.dto';
import { NotificationService } from '../notification/notification.service';
import { OrderService } from '../order/order.service';
import { RedisKeys } from '../redis/redis.dto';
import { RedisService } from '../redis/redis.service';
import { User } from '../user/user.schema';
import { VisitService } from '../visit/visit.service';
import { AppWebSocketGateway } from '../websocket/websocket.gateway';
import { AccountingService } from './../accounting/accounting.service';
import { HepsiburadaService } from './../hepsiburada/hepsiburada.service';
import { IdefixService } from './../idefix/idefix.service';
import { IkasService } from './../ikas/ikas.service';
import { LocationService } from './../location/location.service';
import { N11Service } from './../n11/n11.service';
import { PanelControlService } from './../panelControl/panelControl.service';
import { ShopifyService } from './../shopify/shopify.service';
import { TrendyolService } from './../trendyol/trendyol.service';
import { MenuCategory } from './category.schema';
import { MenuItem, PriceHistory } from './item.schema';
import { Kitchen } from './kitchen.schema';
import { normalizeAdditionalCategories } from './menu-item.util';
import {
  CreateBulkItemDto,
  CreateCategoryDto,
  CreateItemDto,
  CreateKitchenDto,
  CreatePopularDto,
  CreateUpperCategoryDto,
} from './menu.dto';
import { Popular } from './popular.schema';
import { UpperCategory } from './upperCategory.schema';

@Injectable()
export class MenuService {
  private readonly logger = new Logger(MenuService.name);

  constructor(
    @InjectModel(MenuCategory.name)
    private categoryModel: Model<MenuCategory>,
    @InjectModel(MenuItem.name) private itemModel: Model<MenuItem>,
    @InjectModel(Popular.name) private popularModel: Model<Popular>,
    @InjectModel(Kitchen.name) private kitchenModel: Model<Kitchen>,
    @InjectModel(UpperCategory.name)
    private upperCategoryModel: Model<UpperCategory>,
    private readonly websocketGateway: AppWebSocketGateway,
    private readonly panelControlService: PanelControlService,
    @Inject(forwardRef(() => OrderService))
    private readonly orderService: OrderService,
    @Inject(forwardRef(() => AccountingService))
    private readonly accountingService: AccountingService,
    @Inject(forwardRef(() => IkasService))
    private readonly IkasService: IkasService,
    @Inject(forwardRef(() => ShopifyService))
    private readonly shopifyService: ShopifyService,
    @Inject(forwardRef(() => TrendyolService))
    private readonly trendyolService: TrendyolService,
    @Inject(forwardRef(() => HepsiburadaService))
    private readonly hepsiburadaService: HepsiburadaService,
    @Inject(forwardRef(() => N11Service))
    private readonly n11Service: N11Service,
    @Inject(forwardRef(() => IdefixService))
    private readonly idefixService: IdefixService,
    private readonly locationService: LocationService,
    private readonly redisService: RedisService,
    private readonly activityService: ActivityService,
    private readonly notificationService: NotificationService,
    private readonly visitService: VisitService,
    private readonly customerPopupService: CustomerPopupService,
  ) {}

  async findAllCategories() {
    try {
      // Attempt to retrieve categories from Redis cache
      const redisCategories = await this.redisService.get(
        RedisKeys.MenuCategories,
      );
      if (redisCategories) {
        return redisCategories; // Return cached categories if available
      }
    } catch (error) {
      this.logger.error('Failed to retrieve categories from Redis:', error);
    }

    try {
      const allCategories = await this.categoryModel
        .find({ isDeleted: { $ne: true } })
        .sort({ order: 'asc' })
        .exec();

      // If categories are found, cache them in Redis
      if (allCategories.length > 0) {
        await this.redisService.set(RedisKeys.MenuCategories, allCategories);
      }
      return allCategories; // Return categories from the database
    } catch (error) {
      this.logger.error('Failed to retrieve categories from database:', error);
      throw new HttpException(
        'Could not retrieve categories',
        HttpStatus.NOT_FOUND,
      );
    }
  }
  async openItemLocation(itemId: number, locationId: number) {
    const item = await this.itemModel.findByIdAndUpdate(itemId, {
      $push: { locations: locationId },
    });
    if (!item) {
      throw new HttpException('Item not found', HttpStatus.NOT_FOUND);
    }
    this.websocketGateway.emitItemChanged();
    await this.syncCustomerPopupsForItemLocation(itemId, locationId, true);
    return item;
  }
  async closeItemLocation(itemId: number, locationId: number) {
    const item = await this.itemModel.findByIdAndUpdate(itemId, {
      $pull: { locations: locationId },
    });
    if (!item) {
      throw new HttpException('Item not found', HttpStatus.NOT_FOUND);
    }
    this.websocketGateway.emitItemChanged();
    await this.syncCustomerPopupsForItemLocation(itemId, locationId, false);
    return item;
  }

  /**
   * Auto-close (or reopen) customer popups that watch this item for this location.
   * Wrapped so a popup-sync failure never breaks the underlying stock/menu update.
   */
  private async syncCustomerPopupsForItemLocation(
    itemId: number,
    locationId: number,
    isNowAvailable: boolean,
  ) {
    try {
      const popups = await this.customerPopupService.findPopupsWatchingItem(
        itemId,
        locationId,
      );
      if (popups.length === 0) return;

      for (const popup of popups) {
        if (!isNowAvailable) {
          if (popup.isActive) {
            await this.customerPopupService.setActive(popup._id, false);
          }
          continue;
        }

        if (!popup.isActive) {
          const allAvailable = await this.areSelectedItemsAvailable(
            popup.selectedMenuItems,
            popup.locations,
          );
          if (allAvailable) {
            await this.customerPopupService.setActive(popup._id, true);
          }
        }
      }
    } catch (error) {
      this.logger.error(
        'Failed to sync customer popups for item location change:',
        error,
      );
    }
  }

  // A campaign record is a popup-selected item with no matchedProduct: a bundle
  // rather than a product of its own. It is open only on its popup's days.
  async syncCampaignItemsForToday() {
    try {
      const popups = (await this.customerPopupService.findAll()).filter(
        (popup) => popup.selectedMenuItems?.length && popup.locations?.length,
      );
      if (popups.length === 0) return;

      const campaignItems = await this.itemModel.find({
        _id: {
          $in: [...new Set(popups.flatMap((p) => p.selectedMenuItems))],
        },
        deleted: { $ne: true },
        matchedProduct: { $in: [null, ''] },
      });
      if (campaignItems.length === 0) return;

      const now = new Date();
      const todayWeekday = now.getDay() === 0 ? 7 : now.getDay();
      const todayDDMM = `${String(now.getDate()).padStart(2, '0')}-${String(
        now.getMonth() + 1,
      ).padStart(2, '0')}`;

      // Decide first, apply once: an item is open when *any* popup covers today.
      const managedLocations = new Map<number, Set<number>>();
      const campaignDayLocations = new Map<number, Set<number>>();
      for (const popup of popups) {
        const isCampaignDay =
          popup.triggerType === TriggerType.SPECIAL_DAY
            ? popup.specialDate === todayDDMM
            : popup.periodicDays?.includes(todayWeekday);

        for (const itemId of popup.selectedMenuItems) {
          if (!managedLocations.has(itemId)) {
            managedLocations.set(itemId, new Set());
            campaignDayLocations.set(itemId, new Set());
          }
          for (const locationId of popup.locations) {
            managedLocations.get(itemId).add(locationId);
            if (isCampaignDay) {
              campaignDayLocations.get(itemId).add(locationId);
            }
          }
        }
      }

      for (const item of campaignItems) {
        const managed = managedLocations.get(item._id);
        if (!managed) continue;
        const openToday = campaignDayLocations.get(item._id);

        for (const locationId of managed) {
          const isOpen = item.locations.includes(locationId);
          const shouldBeOpen = openToday.has(locationId);

          if (!shouldBeOpen && isOpen) {
            await this.closeItemLocation(item._id, locationId);
          } else if (
            shouldBeOpen &&
            !isOpen &&
            (await this.isCampaignItemInStock(item, locationId))
          ) {
            await this.openItemLocation(item._id, locationId);
          }
        }
      }
    } catch (error) {
      this.logger.error('Failed to sync campaign items for today:', error);
    }
  }

  private async isCampaignItemInStock(
    item: MenuItem,
    locationId: number,
  ): Promise<boolean> {
    const productIds = (item.itemProduction ?? []).map((p) => p.product);
    if (productIds.length === 0) return true;
    const location = await this.locationService.findLocationById(locationId);
    for (const productId of productIds) {
      const stocks = await this.accountingService.findProductStock(productId);
      const ownStock =
        stocks.find((s) => s.location === locationId)?.quantity ?? 0;
      const fallbackStock =
        stocks.find((s) => s.location === location?.fallbackStockLocation)
          ?.quantity ?? 0;
      if (ownStock <= 0 && fallbackStock <= 0) return false;
    }
    return true;
  }

  private async areSelectedItemsAvailable(
    itemIds: number[],
    locationIds: number[],
  ): Promise<boolean> {
    if (!itemIds?.length || !locationIds?.length) return false;
    const uniqueItemIds = [...new Set(itemIds)];
    const items = await this.itemModel.find(
      { _id: { $in: uniqueItemIds }, deleted: { $ne: true } },
      { _id: 1, locations: 1 },
    );
    if (items.length !== uniqueItemIds.length) return false;
    return items.every((item) =>
      locationIds.every((locationId) => item.locations.includes(locationId)),
    );
  }
  async findActiveCategories() {
    try {
      // Attempt to retrieve active categories from Redis cache
      const redisActiveCategories = await this.redisService.get(
        RedisKeys.ActiveMenuCategories,
      );
      if (redisActiveCategories) {
        return redisActiveCategories; // Return cached active categories if available
      }
    } catch (error) {
      this.logger.error(
        'Failed to retrieve active categories from Redis:',
        error,
      );
    }

    try {
      const activeCategories = await this.categoryModel
        .find({ active: true, isDeleted: { $ne: true } })
        .sort({ order: 'asc' })
        .exec();

      // If active categories are found, cache them in Redis
      if (activeCategories.length > 0) {
        await this.redisService.set(
          RedisKeys.ActiveMenuCategories,
          activeCategories,
        );
      }
      return activeCategories; // Return active categories from the database
    } catch (error) {
      this.logger.error(
        'Failed to retrieve active categories from database:',
        error,
      );
      throw new HttpException(
        'Could not retrieve active categories',
        HttpStatus.NOT_FOUND,
      );
    }
  }
  async findAllItems(): Promise<MenuItem[]> {
    const nonDeletedCategories = await this.categoryModel
      .find({ isDeleted: { $ne: true } })
      .select('_id')
      .lean();
    const categoryIds = nonDeletedCategories.map((cat) => cat._id);
    return this.itemModel
      .find({ category: { $in: categoryIds } })
      .sort({ order: 'asc' })
      .exec();
  }
  async findAllUndeletedItems() {
    try {
      // Attempt to retrieve items from Redis cache
      const redisItems = await this.redisService.get(RedisKeys.MenuItems);
      if (redisItems) {
        return redisItems; // Return cached items if available
      }
    } catch (error) {
      this.logger.error('Failed to retrieve items from Redis:', error);
    }

    try {
      const nonDeletedCategories = await this.categoryModel
        .find({ isDeleted: { $ne: true } })
        .select('_id')
        .lean();
      const categoryIds = nonDeletedCategories.map((cat) => cat._id);

      const allItems = await this.itemModel
        .find({ deleted: { $ne: true }, category: { $in: categoryIds } })
        .sort({ category: 1, order: 1 })
        .exec();

      // If items are found, cache them in Redis
      if (allItems.length > 0) {
        await this.redisService.set(RedisKeys.MenuItems, allItems);
      }
      return allItems; // Return items from the database
    } catch (error) {
      this.logger.error('Failed to retrieve items from database:', error);
      throw new HttpException('Could not retrieve items', HttpStatus.NOT_FOUND);
    }
  }

  async findOyunAlItems() {
    // 1. Fetch only the fields we care about + matchedProduct
    const items = await this.itemModel
      .find(
        { category: { $in: [25, 26, 27] }, deleted: { $ne: true } },
        {
          _id: 1,
          name: 1,
          description: 1,
          imageUrl: 1,
          order: 1,
          price: 1,
          category: 1,
          onlinePrice: 1,
          matchedProduct: 1,
        },
      )
      .lean();
    const stocks = await this.accountingService.findAllStocks();
    const inStock = items.filter((item) => {
      if (!item.matchedProduct) {
        return true;
      }
      const totalQty = stocks
        .filter((s) => s.product === item.matchedProduct)
        .reduce((sum, s) => sum + s.quantity, 0);
      return totalQty > 0;
    });
    return inStock;
  }

  async findOyunAlItemsWithoutStockFilter() {
    return this.itemModel
      .find(
        { category: { $in: [25, 26] }, deleted: { $ne: true } },
        {
          _id: 1,
          name: 1,
          description: 1,
          imageUrl: 1,
          order: 1,
          price: 1,
          category: 1,
          onlinePrice: 1,
          matchedProduct: 1,
        },
      )
      .lean();
  }

  async findItemsWithIkasId() {
    return this.itemModel.find({
      ikasId: { $nin: [null, ''] },
      deleted: { $ne: true },
    });
  }

  async findItemsWithHepsiBuradaSku() {
    return this.itemModel.find({
      hepsiBuradaSku: { $nin: [null, ''] },
      matchedProduct: { $nin: [null, ''] },
      deleted: { $ne: true },
    });
  }

  async findItemsWithN11StockCode() {
    return this.itemModel.find({
      n11StockCode: { $nin: [null, ''] },
      matchedProduct: { $nin: [null, ''] },
      deleted: { $ne: true },
    });
  }

  async findItemsWithIdefixBarcode() {
    return this.itemModel.find({
      idefixBarcode: { $nin: [null, ''] },
      matchedProduct: { $nin: [null, ''] },
      deleted: { $ne: true },
    });
  }

  async updateItemField(id: number, fields: Partial<MenuItem>) {
    return this.itemModel.findByIdAndUpdate(
      id,
      { $set: fields },
      { new: true },
    );
  }

  async updateIkasItemsIkasIdFields(sendItems: MenuItem[]) {
    const items = await this.itemModel.find();
    Promise.all(
      items?.map(async (item) => {
        const ikasItem = sendItems?.find((i) => i._id === item._id);
        if (ikasItem) {
          await this.itemModel.findByIdAndUpdate(item._id, {
            ikasId: ikasItem.ikasId,
          });
        }
      }),
    );
    this.websocketGateway.emitItemChanged();
  }

  async findItemsInCategoryArray(categories: number[]) {
    return this.itemModel.find({
      $or: [
        { category: { $in: categories } },
        { additionalCategories: { $in: categories } },
      ],
      deleted: { $ne: true },
    });
  }

  async findDaVinciGameItems() {
    return this.itemModel.find({
      isDaVinciGame: true,
      deleted: { $ne: true },
    });
  }

  async findNeotroyGameItems() {
    return this.itemModel.find({
      isNeotroyGame: true,
      deleted: { $ne: true },
    });
  }

  async findPreOrderItems() {
    return this.itemModel.find({
      isPreOrder: true,
      deleted: { $ne: true },
    });
  }

  async setOrder(user: User) {
    const items = await this.itemModel.find();
    items.forEach(async (item, index) => {
      await this.itemModel.findByIdAndUpdate(item._id, { order: index + 1 });
    });
    this.websocketGateway.emitItemChanged();
  }
  async createCategory(createCategoryDto: CreateCategoryDto) {
    const lastCategory = await this.categoryModel
      .findOne({})
      .sort({ order: 'desc' });
    const category = await this.categoryModel.create({
      ...createCategoryDto,
      order: lastCategory ? lastCategory.order + 1 : 1,
      orderCategoryOrder: lastCategory ? lastCategory.order + 1 : 1,
      locations: [1, 2],
      active: true,
    });
    if (createCategoryDto?.isKitchenMenu) {
      const orderDataPage = await this.panelControlService.getPage(
        'order_datas',
      );
      if (!orderDataPage.tabs.find((tab) => tab.name === category.name)) {
        orderDataPage.tabs.push({
          name: category.name,
          permissionRoles: [1],
        });
        await orderDataPage.save();
      }
    }
    this.websocketGateway.emitCategoryChanged();
    return category;
  }

  async updateCategory(id: number, updates: UpdateQuery<MenuCategory>) {
    const category = await this.categoryModel.findByIdAndUpdate(id, updates, {
      new: true,
    });
    if (updates.locations) {
      const items = await this.itemModel.find({
        $or: [{ category: id }, { additionalCategories: id }],
      });
      await Promise.all(
        items.map(async (item) => {
          const filteredLocations = item.locations.filter((location) =>
            updates.locations.includes(location),
          );
          await this.itemModel.findByIdAndUpdate(item._id, {
            locations: filteredLocations,
          });
        }),
      );

      this.websocketGateway.emitItemChanged();
    }
    if (updates.isKitchenMenu) {
      const ordersPage = await this.panelControlService.getPage('orders');
      const orderDataPage = await this.panelControlService.getPage(
        'order_datas',
      );
      if (!orderDataPage.tabs.find((tab) => tab.name === category.name)) {
        orderDataPage.tabs.push({
          name: category.name,
          permissionRoles: [1],
        });
        if (
          !ordersPage.tabs.find(
            (tab) => tab.name === category.name + ' ' + 'Menu',
          )
        ) {
          ordersPage.tabs.push({
            name: category.name + ' ' + 'Menu',
            permissionRoles: [1],
          });
          Promise.all([await ordersPage.save(), await orderDataPage.save()]);
        }
      }
      if (updates?.kitchen) {
      }
    }

    // Sync menu items with current stock when disableWhenOutOfStock is enabled
    if (updates.disableWhenOutOfStock === true) {
      const items = await this.itemModel.find({
        $or: [{ category: id }, { additionalCategories: id }],
      });
      const locations = await this.locationService.findAllLocations();

      await Promise.all(
        items.map(async (item) => {
          if (item.matchedProduct) {
            const stocks = await this.accountingService.findProductStock(
              item.matchedProduct,
            );

            for (const location of locations) {
              // Only process if category is available in this location
              if (!category.locations.includes(location._id)) {
                continue;
              }

              const stock = stocks.find((s) => s.location === location._id);
              const isItemInLocation = item.locations.includes(location._id);

              if (stock && stock.quantity <= 0 && isItemInLocation) {
                if (
                  await this.accountingService.shouldCloseItemOnStockOut(
                    item.matchedProduct,
                    location._id,
                    stocks,
                  )
                ) {
                  await this.closeItemLocation(item._id, location._id);
                }
              } else if (stock && stock.quantity > 0 && !isItemInLocation) {
                await this.openItemLocation(item._id, location._id);
              }
            }
          }
        }),
      );
    }

    this.websocketGateway.emitCategoryChanged();
    return category;
  }
  async updateKitchenCategory(
    user: User,
    id: number,
    updates: UpdateQuery<MenuCategory>,
  ) {
    const category = await this.categoryModel.findByIdAndUpdate(id, updates, {
      new: true,
    });
    const statusKey = updates?.active
      ? 'Status.Activated'
      : 'Status.Deactivated';
    const message = {
      key: 'BrandActivationStatus',
      params: {
        brand: category.name,
        status: statusKey,
      },
    };
    const notificationEvents =
      await this.notificationService.findAllEventNotifications();

    const eventType = updates?.active
      ? NotificationEventType.KITCHENACTIVATED
      : NotificationEventType.KITCHENDEACTIVATED;

    const kitchenEvent = notificationEvents.find(
      (notification) => notification.event === eventType,
    );
    if (kitchenEvent) {
      await this.notificationService.createNotification({
        type: kitchenEvent.type,
        createdBy: kitchenEvent.createdBy,
        selectedUsers: kitchenEvent.selectedUsers,
        selectedLocations: kitchenEvent.selectedLocations,
        selectedRoles: kitchenEvent.selectedRoles,
        seenBy: [],
        event: eventType,
        message,
      });
    }
    this.websocketGateway.emitCategoryChanged();
    return category;
  }
  async removeCategory(id: number) {
    const deletedCategory = await this.categoryModel.findById(id);
    if (!deletedCategory) {
      throw new HttpException('Category not found', HttpStatus.NOT_FOUND);
    }

    try {
      await this.categoryModel.updateMany(
        {
          isDeleted: { $ne: true },
          order: { $gt: deletedCategory.order },
        },
        {
          $inc: { order: -1 },
        },
      );
    } catch (error) {
      throw new HttpException(
        'Problem occured while deleting category',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
    const category = await this.categoryModel.findByIdAndUpdate(
      id,
      { isDeleted: true },
      { new: true },
    );
    this.websocketGateway.emitCategoryChanged();
    return category;
  }

  async findByIkasId(id: string) {
    const item = await this.itemModel.findOne({
      ikasId: id,
      deleted: { $ne: true },
    });

    return item;
  }

  async findByShopifyId(id: string) {
    const item = await this.itemModel.findOne({
      shopifyId: id,
      deleted: { $ne: true },
    });
    return item;
  }

  async findByShopifyVariantId(variantId: string) {
    const item = await this.itemModel.findOne({
      shopifyVariantId: variantId,
      deleted: { $ne: true },
    });
    return item;
  }

  async findByTrendyolBarcode(trendyolBarcode: string) {
    const item = await this.itemModel.findOne({
      trendyolBarcode: trendyolBarcode,
      deleted: { $ne: true },
    });
    return item;
  }

  async findByHepsiBuradaSku(hepsiBuradaSku: string) {
    const item = await this.itemModel.findOne({
      hepsiBuradaSku: hepsiBuradaSku,
      deleted: { $ne: true },
    });
    return item;
  }

  async findByN11StockCode(n11StockCode: string) {
    const item = await this.itemModel.findOne({
      n11StockCode,
      deleted: { $ne: true },
    });
    return item;
  }

  async findByAmazonSku(amazonSku: string) {
    const item = await this.itemModel.findOne({
      amazonSku,
      deleted: { $ne: true },
    });
    return item;
  }

  async findByIdefixBarcode(idefixBarcode: string) {
    const item = await this.itemModel.findOne({
      idefixBarcode,
      deleted: { $ne: true },
    });
    return item;
  }

  async findItemById(id: number) {
    const item = await this.itemModel.findOne({
      _id: id,
      deleted: { $ne: true },
    });
    return item;
  }

  async findCategoryById(id: number) {
    return this.categoryModel.findById(id);
  }

  async getAllIkasItems() {
    const items = await this.itemModel.find({
      ikasId: { $nin: [null, ''] },
      matchedProduct: { $nin: [null, ''] },
      deleted: { $ne: true },
    });
    return items;
  }

  async getAllShopifyItems() {
    const items = await this.itemModel.find({
      shopifyId: { $nin: [null, ''] },
      matchedProduct: { $nin: [null, ''] },
      deleted: { $ne: true },
    });
    return items;
  }

  /**
   * Updates ikasVariantId for all menu items that have ikasId
   * Fetches all products once from Ikas API, then finds variants for each item
   * Skips items that already have ikasVariantId
   * @returns Object with success count, failed count, and details
   */
  // async updateIkasVariantIds() {
  //   // Get only items that have ikasId but don't have ikasVariantId yet
  //   const items = await this.itemModel.find({
  //     ikasId: { $nin: [null, ''] },
  //     $or: [
  //       { ikasVariantId: { $exists: false } },
  //       { ikasVariantId: null },
  //       { ikasVariantId: '' },
  //     ],
  //     deleted: { $ne: true },
  //   });

  //   const results = {
  //     total: items.length,
  //     skipped: 0,
  //     success: 0,
  //     failed: 0,
  //     details: [] as Array<{
  //       itemId: number;
  //       itemName: string;
  //       ikasId: string;
  //       status: 'success' | 'failed' | 'skipped';
  //       variantId?: string;
  //       error?: string;
  //     }>,
  //   };

  //   if (items.length === 0) {
  //     return {
  //       ...results,
  //       message: 'No items to update. All items already have ikasVariantId.',
  //     };
  //   }

  //   // Fetch all products once from Ikas API
  //   let allProducts: any[] = [];
  //   try {
  //     allProducts = await this.IkasService.getAllProducts();
  //   } catch (error) {
  //     // If getAllProducts fails, mark all items as failed
  //     for (const item of items) {
  //       results.details.push({
  //         itemId: item._id,
  //         itemName: item.name,
  //         ikasId: item.ikasId || '',
  //         status: 'failed',
  //         error: `Failed to fetch products from Ikas: ${
  //           error?.message || 'Unknown error'
  //         }`,
  //       });
  //       results.failed++;
  //     }
  //     return results;
  //   }

  //   // Process each item
  //   for (const item of items) {
  //     try {
  //       if (!item.ikasId) {
  //         results.details.push({
  //           itemId: item._id,
  //           itemName: item.name,
  //           ikasId: item.ikasId || '',
  //           status: 'failed',
  //           error: 'No ikasId found',
  //         });
  //         results.failed++;
  //         continue;
  //       }

  //       // Skip if already has ikasVariantId (shouldn't happen due to query, but double-check)
  //       if (item.ikasVariantId) {
  //         results.details.push({
  //           itemId: item._id,
  //           itemName: item.name,
  //           ikasId: item.ikasId,
  //           status: 'skipped',
  //           variantId: item.ikasVariantId,
  //         });
  //         results.skipped++;
  //         continue;
  //       }

  //       // Find product in the fetched list
  //       const product = allProducts.find((p) => p?.id === item.ikasId);

  //       if (!product || !product.variants || product.variants.length === 0) {
  //         results.details.push({
  //           itemId: item._id,
  //           itemName: item.name,
  //           ikasId: item.ikasId,
  //           status: 'failed',
  //           error: 'Product not found or has no variants',
  //         });
  //         results.failed++;
  //         continue;
  //       }

  //       const variantId = product.variants[0].id;

  //       // Update the item with variant ID
  //       await this.itemModel.findByIdAndUpdate(item._id, {
  //         ikasVariantId: variantId,
  //       });

  //       results.details.push({
  //         itemId: item._id,
  //         itemName: item.name,
  //         ikasId: item.ikasId,
  //         status: 'success',
  //         variantId: variantId,
  //       });
  //       results.success++;
  //     } catch (error) {
  //       results.details.push({
  //         itemId: item._id,
  //         itemName: item.name,
  //         ikasId: item.ikasId || '',
  //         status: 'failed',
  //         error: error?.message || 'Unknown error',
  //       });
  //       results.failed++;
  //       this.logger.error(
  //         `Error updating variant ID for item ${item._id} (${item.name}):`,
  //         error,
  //       );
  //     }
  //   }

  //   return results;
  // }
  async findByMatchedProduct(id: string) {
    const item = await this.itemModel.findOne({
      matchedProduct: id,
      deleted: { $ne: true },
    });
    return item;
  }
  async createItem(user: User, createItemDto: CreateItemDto) {
    try {
      const additionalCategories = normalizeAdditionalCategories(
        createItemDto.category,
        createItemDto.additionalCategories,
      );
      const lastItem = await this.itemModel.findOne({}).sort({ order: 'desc' });
      const deletedItem = await this.itemModel.findOne({
        deleted: true,
        name: createItemDto.name,
      });
      if (deletedItem) {
        await this.itemModel.findByIdAndUpdate(deletedItem._id, {
          ...createItemDto,
          additionalCategories,
          matchedProduct: null,
          deleted: false,
        });
        await this.websocketGateway.emitItemChanged();
        return deletedItem;
      }
      const item = new this.itemModel({
        ...createItemDto,
        additionalCategories,
        order: lastItem ? lastItem.order + 1 : 1,
      });

      if (createItemDto?.matchedProduct) {
        const items = await this.itemModel.find({
          matchedProduct: createItemDto.matchedProduct,
        });

        if (items.length > 0) {
          for (const existingItem of items) {
            await this.itemModel.findByIdAndUpdate(existingItem._id, {
              matchedProduct: null,
              itemProduction: existingItem.itemProduction.filter(
                (ip) => ip.product !== existingItem.matchedProduct,
              ),
            });
          }
        }

        item.itemProduction = [
          {
            product: createItemDto.matchedProduct,
            quantity: 1,
            isDecrementStock: true,
          },
        ];

        await this.accountingService.updateItemProduct(
          user,
          createItemDto.matchedProduct,
          { matchedMenuItem: item._id },
        );
      }

      await item.save();
      this.websocketGateway.emitItemChanged();
      return item;
    } catch (error) {
      this.logger.error('Error creating item:', error);
      throw new HttpException(
        `Error creating item: ${error.message}`,
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }
  async createDamagedItem(
    user: User,
    itemId: number,
    stockQuantity: number,
    price: number,
    category: number,
    name: string,
    oldStockLocation: number,
    newStockLocation: number,
  ) {
    try {
      const item = await this.itemModel.findById(itemId);
      if (!item) {
        throw new HttpException('Item not found', HttpStatus.NOT_FOUND);
      }
      const locations = await this.locationService.findStockLocations();
      let matchedProduct = null;

      // Handling matched product
      if (item.matchedProduct) {
        try {
          const foundProduct = await this.accountingService.findProductById(
            item.matchedProduct,
          );
          const objectFoundProduct = foundProduct.toObject();
          delete objectFoundProduct.matchedMenuItem;
          delete objectFoundProduct._id;
          objectFoundProduct.baseQuantities = locations.map((location) => {
            return {
              location: location._id,
              quantity: 0,
            };
          });
          const foundDamagedProduct =
            await this.accountingService.findProductByName(name);
          if (foundDamagedProduct) {
            matchedProduct = foundDamagedProduct;
          } else {
            matchedProduct = await this.accountingService.createProduct(user, {
              ...(objectFoundProduct as any),
              name: name,
            });
          }
        } catch (error) {
          this.logger.error('Error in menu operation:', error);
          throw new HttpException(
            'Failed to handle matched product',
            HttpStatus.INTERNAL_SERVER_ERROR,
          );
        }
      }
      const objectItem = item.toObject();
      // Deleting old item images
      delete objectItem._id;
      delete objectItem.imageUrl;
      delete objectItem.productImages;
      delete objectItem.itemProduction;
      delete objectItem.ikasId;
      delete objectItem.priceHistory;
      delete objectItem.shopifyId;
      delete objectItem.trendyolBarcode;
      delete objectItem.hepsiBuradaSku;
      delete objectItem.n11StockCode;
      delete objectItem.idefixBarcode;
      delete objectItem.amazonSku;
      // Check if a damaged MenuItem with this name already exists
      const existingDamagedItem = await this.itemModel.findOne({ name });

      let damagedItem: MenuItem;
      if (existingDamagedItem) {
        const priceChanged = existingDamagedItem.price !== price;
        damagedItem = await this.itemModel.findByIdAndUpdate(
          existingDamagedItem._id,
          {
            price,
            ...(priceChanged && {
              priceHistory: [
                ...(existingDamagedItem.priceHistory || []),
                { price, date: new Date().toISOString() },
              ],
            }),
          },
          { new: true },
        );
      } else {
        // Creating a new item
        const newItemData = {
          ...objectItem,
          name,
          category,
          price,
          priceHistory: [{ price, date: new Date().toISOString() }],
          ...(matchedProduct && {
            matchedProduct: matchedProduct._id,
            itemProduction: [
              {
                product: matchedProduct._id,
                quantity: 1,
                isDecrementStock: true,
              },
            ],
          }),
        };
        damagedItem = await this.itemModel.create(newItemData);
        if (matchedProduct) {
          await this.accountingService.updateItemProduct(
            user,
            matchedProduct._id,
            {
              matchedMenuItem: damagedItem._id,
            },
          );
        }
      }

      // Handling stock
      if (item.matchedProduct) {
        const foundStock = await this.accountingService.findProductStock(
          item.matchedProduct,
        );
        const foundLocationStock = foundStock.find(
          (stock) => stock.location === oldStockLocation,
        );

        if (foundLocationStock) {
          await this.accountingService.updateStock(
            user,
            foundLocationStock._id,
            {
              product: item.matchedProduct,
              location: oldStockLocation,
              quantity: foundLocationStock.quantity - stockQuantity,
            },
          );
        }
      }
      for (const location of locations) {
        // Creating a new stock for the new product
        await this.accountingService.createStock(user, {
          product: damagedItem.matchedProduct,
          location: location._id,
          quantity: location._id === newStockLocation ? stockQuantity : 0,
          status: StockHistoryStatusEnum.STOCKENTRY,
        });
      }
      await this.websocketGateway.emitItemChanged();
    } catch (error) {
      this.logger.error('Error in menu operation:', error);
      throw new HttpException(
        'Error creating damaged item',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async updateItem(user: User, id: number, updates: UpdateQuery<MenuItem>) {
    const item = await this.itemModel.findById(id);
    if (!item) {
      throw new HttpException('Item not found', HttpStatus.NOT_FOUND);
    }
    if (updates?.matchedProduct) {
      const items = await this.itemModel.find({
        _id: { $ne: id },
        matchedProduct: updates.matchedProduct,
      });
      if (items.length > 0) {
        for (const existingItem of items) {
          await this.itemModel.findByIdAndUpdate(existingItem._id, {
            matchedProduct: null,
            itemProduction: [
              ...existingItem?.itemProduction?.filter(
                (itemProductionItem) =>
                  itemProductionItem.product !== existingItem.matchedProduct,
              ),
            ],
          });
        }
      }
      const matchedProduct = await this.accountingService.findProductById(
        updates.matchedProduct,
      );
      if (matchedProduct?.matchedMenuItem !== item._id) {
        await this.accountingService.updateItemProduct(
          user,
          updates.matchedProduct,
          {
            matchedMenuItem: item._id,
          },
        );
      }
      if (
        !item?.matchedProduct ||
        item.matchedProduct !== updates.matchedProduct
      ) {
        updates.itemProduction = [
          ...item.itemProduction.filter(
            (itemProductionItem) =>
              ![item.matchedProduct, updates.matchedProduct].includes(
                itemProductionItem.product,
              ),
          ),
          {
            product: updates.matchedProduct,
            quantity: 1,
            isDecrementStock: true,
          },
        ];

        if (
          item?.matchedProduct &&
          item?.matchedProduct !== updates.matchedProduct
        ) {
          await this.accountingService.updateItemProduct(
            user,
            item.matchedProduct,
            {
              matchedMenuItem: null,
            },
          );
        }
      }
    }
    // if matched product removed from an item. Only when the request
    // actually sends matchedProduct (empty/null): a partial update that
    // leaves the field out (e.g. only images) must keep the match.
    if (
      item?.matchedProduct &&
      Object.prototype.hasOwnProperty.call(updates, 'matchedProduct') &&
      !updates.matchedProduct
    ) {
      updates.itemProduction = [
        ...item.itemProduction.filter(
          (itemProductionItem) =>
            itemProductionItem.product !== item.matchedProduct,
        ),
      ];
      await this.accountingService.updateItemProduct(
        user,
        item.matchedProduct,
        {
          matchedMenuItem: null,
        },
      );
    }
    const priceChanged =
      updates.hasOwnProperty('price') && item.price !== updates.price;
    const onlinePriceChanged =
      updates.hasOwnProperty('onlinePrice') &&
      item.onlinePrice !== updates.onlinePrice;

    if (priceChanged) {
      updates.priceHistory = [
        ...item.priceHistory,
        { price: updates.price, date: new Date().toISOString() },
      ];
      updates.priceHistory = this.prunePriceHistory(updates.priceHistory);
    }

    const primaryCategoryId =
      updates.category !== undefined
        ? Number(updates.category)
        : typeof item.category === 'number'
        ? item.category
        : (item.category as MenuCategory)._id;
    const additionalSource =
      updates.additionalCategories !== undefined
        ? (updates.additionalCategories as number[])
        : item.additionalCategories ?? [];
    updates.additionalCategories = normalizeAdditionalCategories(
      primaryCategoryId,
      additionalSource,
    );

    const updatedItem = await this.itemModel.findByIdAndUpdate(
      id,
      {
        ...updates,
        suggestedDiscount: updates.suggestedDiscount ?? null,
      },
      {
        new: true,
      },
    );
    this.activityService.addUpdateActivity(
      user,
      ActivityType.UPDATE_MENU_ITEM,
      item,
      updatedItem,
    );

    // Update Shopify price if the price changed and item has shopifyId
    if (priceChanged && updatedItem.shopifyId) {
      const shopifyVariantId = await this.shopifyService.resolveVariantId(
        updatedItem.shopifyId,
        updatedItem.shopifyVariantId,
      );
      if (shopifyVariantId) {
        await this.shopifyService.updateProductPrice(
          updatedItem.shopifyId,
          shopifyVariantId,
          updates.price,
        );
      }
    }

    this.websocketGateway.emitItemChanged();

    // Menü online fiyatı değiştiyse ve ürün Trendyol ile eşleşiyorsa Trendyol fiyatını güncelle
    if (
      onlinePriceChanged &&
      item.trendyolBarcode &&
      typeof updates.onlinePrice === 'number'
    ) {
      try {
        await this.trendyolService.updateProductPriceForMenuItem(
          item.trendyolBarcode,
          updates.onlinePrice,
          updates.onlinePrice,
        );
      } catch (err) {
        this.logger.warn(
          `Trendyol price update failed for item ${id} (barcode: ${item.trendyolBarcode}):`,
          err,
        );
      }
    }

    // Menü online fiyatı değiştiyse ve ürün Hepsiburada ile eşleşiyorsa Hepsiburada fiyatını güncelle
    if (
      onlinePriceChanged &&
      item.hepsiBuradaSku &&
      typeof updates.onlinePrice === 'number'
    ) {
      try {
        await this.hepsiburadaService.updateSingleItemPrice(
          item.hepsiBuradaSku,
          updates.onlinePrice,
        );
      } catch (err) {
        this.logger.warn(
          `Hepsiburada price update failed for item ${id} (sku: ${item.hepsiBuradaSku}):`,
          err,
        );
      }
    }

    if (
      onlinePriceChanged &&
      item.n11StockCode &&
      typeof updates.onlinePrice === 'number'
    ) {
      await this.n11Service.pushPrice(item.n11StockCode, updates.onlinePrice);
    }

    if (
      onlinePriceChanged &&
      item.idefixBarcode &&
      typeof updates.onlinePrice === 'number'
    ) {
      await this.idefixService.pushPrice(
        item.idefixBarcode,
        updates.onlinePrice,
        item.matchedProduct,
      );
    }

    return updatedItem;
  }
  // async syncAllIkasPrices(currency = 'TRY') {
  //   if (process.env.NODE_ENV !== 'production') return;

  //   const items = await this.itemModel.find(
  //     { ikasId: { $exists: true, $ne: null } },
  //     {
  //       ikasId: 1,
  //       price: 1,
  //       onlinePrice: 1,
  //       ikasDiscountedPrice: 1,
  //     },
  //   );

  //   const payload = items.map((it) => ({
  //     productId: it.ikasId,
  //     basePrice: it.price ?? null,
  //     onlinePrice: it.onlinePrice ?? null,
  //   }));
  //   await this.IkasService.bulkUpdatePricesForProducts(payload, currency);
  // }

  async syncAllShopifyPrices() {
    // if (process.env.NODE_ENV !== 'production') return;

    const items = await this.itemModel.find(
      {
        shopifyId: { $exists: true, $ne: null },
      },
      {
        shopifyId: 1,
        shopifyVariantId: 1,
        price: 1,
        onlinePrice: 1,
      },
    );

    const payload = items
      .filter((it) => it.shopifyId)
      .map((it) => ({
        productId: it.shopifyId,
        variantId: it.shopifyVariantId,
        price: it.price,
      }));

    await this.shopifyService.bulkUpdatePricesForProducts(payload);
  }

  async updateItemsOrder(id: number, newOrder: number) {
    const item = await this.itemModel.findById(id);
    if (!item) {
      throw new HttpException('Item not found', HttpStatus.NOT_FOUND);
    }
    await this.itemModel.findByIdAndUpdate(id, { order: newOrder });

    await this.itemModel.updateMany(
      { _id: { $ne: id }, order: { $gte: newOrder } },
      { $inc: { order: 1 } },
    );
    this.websocketGateway.emitItemChanged();
  }
  async updateCategoriesOrder(categoryId: number, newOrder: number) {
    const category = await this.categoryModel.findById(categoryId);
    if (!category) {
      throw new HttpException('Category not found', HttpStatus.NOT_FOUND);
    }
    await this.categoryModel.findByIdAndUpdate(categoryId, { order: newOrder });

    await this.categoryModel.updateMany(
      { _id: { $ne: categoryId }, order: { $gte: newOrder } },
      { $inc: { order: 1 } },
    );
    this.websocketGateway.emitCategoryChanged();
  }
  async updateOrderCategoriesOrder(categoryId: number, newOrder: number) {
    const category = await this.categoryModel.findById(categoryId);
    if (!category) {
      throw new HttpException('Category not found', HttpStatus.NOT_FOUND);
    }
    await this.categoryModel.findByIdAndUpdate(categoryId, {
      orderCategoryOrder: newOrder,
    });

    await this.categoryModel.updateMany(
      { _id: { $ne: categoryId }, orderCategoryOrder: { $gte: newOrder } },
      { $inc: { orderCategoryOrder: 1 } },
    );
    this.websocketGateway.emitCategoryChanged();
  }

  async updateMultipleItems(user: User, items: MenuItem[]) {
    if (!items?.length) {
      return;
    }
    try {
      await Promise.all(
        items.map(async (item) => {
          const foundItem = await this.itemModel.findById(item._id);
          if (!foundItem) {
            return;
          }
          if (foundItem.price !== item.price) {
            foundItem.priceHistory.push({
              price: item.price,
              date: new Date().toISOString(),
            });
          }
          foundItem.name = item.name;
          foundItem.price = item.price;
          foundItem.description = item.description;
          foundItem.sku = item?.sku;
          foundItem.barcode = item?.barcode;
          const onlinePriceChanged =
            item?.onlinePrice != null &&
            (item.onlinePrice as any) !== '-' &&
            foundItem.onlinePrice !== item.onlinePrice;
          if (item?.onlinePrice && (item.onlinePrice as any) !== '-') {
            foundItem.onlinePrice = item.onlinePrice;
          }
          await foundItem.save();

          if (
            onlinePriceChanged &&
            foundItem.trendyolBarcode &&
            typeof item.onlinePrice === 'number'
          ) {
            try {
              await this.trendyolService.updateProductPriceForMenuItem(
                foundItem.trendyolBarcode,
                item.onlinePrice,
                item.onlinePrice,
              );
            } catch (err) {
              this.logger.warn(
                `Trendyol price update failed for item ${foundItem._id}:`,
                err,
              );
            }
          }
          if (
            onlinePriceChanged &&
            foundItem.n11StockCode &&
            typeof item.onlinePrice === 'number'
          ) {
            await this.n11Service.pushPrice(
              foundItem.n11StockCode,
              item.onlinePrice,
            );
          }
          if (
            onlinePriceChanged &&
            foundItem.idefixBarcode &&
            typeof item.onlinePrice === 'number'
          ) {
            await this.idefixService.pushPrice(
              foundItem.idefixBarcode,
              item.onlinePrice,
              foundItem.matchedProduct,
            );
          }
        }),
      );
      // await this.syncAllIkasPrices('TRY');

      this.websocketGateway.emitItemChanged();
    } catch (error) {
      this.logger.error('Error updating items:', error);
      throw new HttpException(
        'Failed to update some items',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async updateProductItem(
    user: User,
    id: number,
    updates: UpdateQuery<MenuItem>,
  ) {
    const item = await this.itemModel.findById(id);
    if (!item) {
      throw new HttpException('Item not found', HttpStatus.NOT_FOUND);
    }

    if (updates?.matchedProduct) {
      const items = await this.itemModel.find({
        _id: { $ne: id },
        matchedProduct: updates.matchedProduct,
      });
      if (items.length > 0) {
        for (const existingItem of items) {
          await this.itemModel.findByIdAndUpdate(existingItem._id, {
            matchedProduct: null,
            itemProduction: [
              ...existingItem.itemProduction.filter(
                (itemProductionItem) =>
                  itemProductionItem.product !== existingItem.matchedProduct,
              ),
            ],
          });
        }
      }
      if (
        !item?.matchedProduct ||
        item.matchedProduct !== updates.matchedProduct
      ) {
        updates.itemProduction = [
          ...item.itemProduction.filter(
            (itemProductionItem) =>
              ![item.matchedProduct, updates.matchedProduct].includes(
                itemProductionItem.product,
              ),
          ),
          {
            product: updates.matchedProduct,
            quantity: 1,
            isDecrementStock: true,
          },
        ];
      }
    }
    // if matched product removed from an item. Only when the request
    // actually sends matchedProduct (empty/null): a partial update that
    // leaves the field out (e.g. only images) must keep the match.
    if (
      item?.matchedProduct &&
      Object.prototype.hasOwnProperty.call(updates, 'matchedProduct') &&
      !updates.matchedProduct
    ) {
      updates.itemProduction = [
        ...item.itemProduction.filter(
          (itemProductionItem) =>
            itemProductionItem.product !== item.matchedProduct,
        ),
      ];
      await this.accountingService.updateItemProduct(
        user,
        item.matchedProduct,
        {
          matchedMenuItem: null,
        },
      );
    }

    if (updates.hasOwnProperty('price') && item.price !== updates.price) {
      updates.priceHistory = [
        ...item.priceHistory,
        { price: updates.price, date: new Date().toISOString() },
      ];
    }

    const updatedItem = await this.itemModel.findByIdAndUpdate(id, updates, {
      new: true,
    });
    this.websocketGateway.emitItemChanged();
    return updatedItem;
  }

  async removeItem(user: User, id: number) {
    const item = await this.itemModel.findByIdAndUpdate(
      id,
      { deleted: true },
      { new: true },
    );
    this.websocketGateway.emitItemChanged();
    return item;
  }
  // this is used for bulk update in menu page
  async updateBulkItems(
    user: User,
    itemIds: number[],
    updates: UpdateQuery<MenuItem>,
  ) {
    const items = await this.itemModel.find({ _id: { $in: itemIds } });
    if (!items.length) {
      throw new HttpException('Items not found', HttpStatus.NOT_FOUND);
    }
    await this.itemModel.updateMany({ _id: { $in: itemIds } }, updates);
    this.websocketGateway.emitItemChanged();
    return items;
  }
  async getAllTrendyolItems() {
    return this.itemModel
      .find({
        trendyolBarcode: { $exists: true },
        matchedProduct: { $exists: true },
      })
      .exec();
  }
  async bulkUpdateShopifyVariantIds(
    variantIdMap: Map<string, string>,
  ): Promise<void> {
    if (variantIdMap.size === 0) {
      return;
    }

    try {
      const bulkOps = Array.from(variantIdMap.entries()).map(
        ([shopifyId, variantId]) => ({
          updateMany: {
            filter: { shopifyId: shopifyId },
            update: { $set: { shopifyVariantId: variantId } },
          },
        }),
      );

      await this.itemModel.bulkWrite(bulkOps);
      this.logger.log(
        `Updated ${variantIdMap.size} shopify variant IDs in database`,
      );
    } catch (error) {
      this.logger.error('Error bulk updating shopify variant IDs', error);
      throw error;
    }
  }
  // popular
  async findAllPopular() {
    return this.popularModel
      .find({
        deleted: { $ne: true },
      })
      .sort({ order: 'asc' });
  }

  async createPopular(createPopularDto: CreatePopularDto) {
    const popularItems = await this.popularModel.find().populate('item');
    const lastItem = popularItems[popularItems?.length - 1];

    const popularItem = await this.popularModel.create({
      ...createPopularDto,
      order: lastItem ? lastItem.order + 1 : 1,
    });
    this.websocketGateway.emitPopularChanged();
    return popularItem;
  }

  async removePopular(id: number) {
    const popularItem = await this.popularModel.findOneAndDelete({ item: id });
    this.websocketGateway.emitPopularChanged();
    return popularItem;
  }
  async updatePopular(id: number, updates: UpdateQuery<Popular>) {
    const popularItem = await this.popularModel.findByIdAndUpdate(id, updates, {
      new: true,
    });
    this.websocketGateway.emitPopularChanged();
    return popularItem;
  }

  async updateMenuItemProduct(stayedProduct: string, removedProduct: string) {
    const items = await this.itemModel.find();

    items.forEach(async (item) => {
      let isUpdated = false;
      const updatedItemProduction = item.itemProduction.map(
        (itemProduction) => {
          if (itemProduction.product === removedProduct) {
            isUpdated = true;
            return {
              ...itemProduction,
              product: stayedProduct,
            };
          }
          return itemProduction;
        },
      );
      if (isUpdated) {
        await this.itemModel.findByIdAndUpdate(item._id, {
          $set: { itemProduction: updatedItemProduction },
        });
      }
    });
    this.websocketGateway.emitItemChanged();
  }
  // kitchen
  async findAllKitchens() {
    try {
      const redisKitchens = await this.redisService.get(RedisKeys.Kitchens);
      if (redisKitchens) {
        return redisKitchens;
      }
    } catch (error) {
      this.logger.error('Failed to retrieve kitchens from Redis:', error);
    }

    try {
      const kitchens = await this.kitchenModel.find().exec();

      if (kitchens.length > 0) {
        await this.redisService.set(RedisKeys.Kitchens, kitchens);
      }
      return kitchens;
    } catch (error) {
      this.logger.error('Failed to retrieve kitchens from database:', error);
      throw new HttpException(
        'Could not retrieve kitchens',
        HttpStatus.NOT_FOUND,
      );
    }
  }

  async createKitchen(createKitchenDto: CreateKitchenDto) {
    const kitchen = new this.kitchenModel({
      ...createKitchenDto,
      soundRoles: [],
    });
    kitchen._id = usernamify(createKitchenDto.name);
    await kitchen.save();
    const ordersPage = await this.panelControlService.getPage('orders');
    ordersPage.tabs.push({
      name: kitchen.name,
      permissionRoles: [1],
    });
    await ordersPage.save();
    this.websocketGateway.emitKitchenChanged();
    return kitchen;
  }
  async updateKitchen(id: string, updates: UpdateQuery<Kitchen>) {
    const kitchen = await this.kitchenModel.findByIdAndUpdate(id, updates, {
      new: true,
    });
    this.websocketGateway.emitKitchenChanged();
    return kitchen;
  }
  async removeKitchen(id: string) {
    const kitchen = await this.kitchenModel.findById(id);
    const ordersPage = await this.panelControlService.getPage('orders');
    ordersPage.tabs = ordersPage.tabs.filter(
      (tab) => tab.name !== kitchen.name,
    );
    await kitchen.remove();
    this.websocketGateway.emitKitchenChanged();
    return kitchen;
  }

  //upper category
  async findAllUpperCategories() {
    return this.upperCategoryModel.find();
  }
  findSingleUpperCategory(id: number) {
    return this.upperCategoryModel.findById(id);
  }

  async createUpperCategory(createUpperCategoryDto: CreateUpperCategoryDto) {
    const upperCategory = await this.upperCategoryModel.create(
      createUpperCategoryDto,
    );
    this.websocketGateway.emitUpperCategoryChanged();
    return upperCategory;
  }

  async updateUpperCategory(id: number, updates: UpdateQuery<UpperCategory>) {
    const upperCategory = await this.upperCategoryModel.findByIdAndUpdate(
      id,
      updates,
      { new: true },
    );
    this.websocketGateway.emitUpperCategoryChanged();
    return upperCategory;
  }

  async removeUpperCategory(id: number) {
    const upperCategory = await this.upperCategoryModel.findById(id);
    await upperCategory.remove();
    this.websocketGateway.emitUpperCategoryChanged();
    return upperCategory;
  }

  // update categories active
  async updateCategoriesActiveness() {
    await this.categoryModel.updateMany({}, { active: true });
    await this.redisService.reset(RedisKeys.MenuItems);
  }
  async findNamesForBulkMatching() {
    const [categories, items] = await Promise.all([
      this.categoryModel.find().select('_id name').lean(),
      this.itemModel
        .find({ deleted: { $ne: true } })
        .select('_id name')
        .lean(),
    ]);
    return { categories, items };
  }
  async createBulkMenuItemWithProduct(createBulkItemDto: CreateBulkItemDto) {
    const lastItem = await this.itemModel.findOne({}).sort({ order: 'desc' });
    const item = new this.itemModel({
      ...createBulkItemDto,
      order: lastItem ? lastItem.order + 1 : 1,
      locations: [1, 2],
      itemPriceHistory: [
        {
          price: createBulkItemDto.price,
          date: format(new Date(), 'yyyy-MM-dd'),
        },
      ],
    });
    await item.save();
    return item;
  }

  async updateForBulkItem(
    id: number,
    product: string,
    itemProduction?: {
      product: string;
      quantity: number;
      isDecrementStock: boolean;
    }[],
  ) {
    await this.itemModel.findByIdAndUpdate(
      id,
      {
        matchedProduct: product,
        itemProduction: itemProduction?.length
          ? itemProduction
          : [
              {
                quantity: 1,
                product: product,
                isDecrementStock: true,
              },
            ],
      },
      { new: true },
    );
  }
  deleteMenuItem(id: number) {
    return this.itemModel.findByIdAndDelete(id);
  }
  // async updateItemIkasCategories() {
  //   try {
  //     const ikasProducts = await this.IkasService.getAllProducts();
  //     const ikasItems = await this.getAllIkasItems();
  //     const ikasCategories =
  //       await this.accountingService.findAllProductCategory();

  //     for (const ikasItem of ikasItems) {
  //       const ikasProduct = ikasProducts.find(
  //         (product) => product.id === ikasItem.ikasId,
  //       );

  //       if (!ikasProduct) {
  //         this.logger.warn(
  //           `No matching product found for IkasItem ID: ${ikasItem.ikasId}`,
  //         );
  //         continue; // Skip this iteration if no matching product is found
  //       }

  //       const foundCategories = ikasCategories.filter((category) =>
  //         ikasProduct.categoryIds.includes(category.ikasId),
  //       );

  //       if (foundCategories.length > 0) {
  //         await this.itemModel.findByIdAndUpdate(
  //           ikasItem._id,
  //           {
  //             productCategories: foundCategories.map(
  //               (category) => category._id,
  //             ),
  //           },
  //           { new: true },
  //         );
  //       }
  //     }

  //     this.websocketGateway.emitItemChanged();
  //   } catch (error) {
  //     this.logger.error('Failed to update Ikas categories:', error);
  //     throw error;
  //   }
  // }

  // async createMultipleIkasProduct(user: User, itemIds: Array<number>) {
  //   const items = await this.itemModel.find({
  //     _id: { $in: itemIds },
  //   });
  //   let failedItems = [];
  //   const ikasCategories =
  //     await this.accountingService.findAllProductCategory();
  //   for (const item of items) {
  //     try {
  //       const ikasCategoryIds = item?.productCategories
  //         ?.map((catId) => ikasCategories.find((c) => c._id === catId)?.ikasId)
  //         ?.filter((ikasId) => ikasId !== undefined); // Ensure undefined values are filtered out
  //       item.productCategories = ikasCategoryIds;
  //       await this.IkasService.createItemProduct(user, item);
  //     } catch (error) {
  //       this.logger.error(
  //         'Failed to create Ikas product for item ID ' + item._id + ':',
  //         error,
  //       );
  //       failedItems.push(item._id);
  //     }
  //   }
  //   if (failedItems.length > 0) {
  //     this.logger.warn('Items that failed to create:', failedItems);
  //   }
  //   return failedItems;
  // }

  async createMultipleShopifyProduct(user: User, itemIds: Array<number>) {
    const items = await this.itemModel.find({
      _id: { $in: itemIds },
    });
    const failedItems = [];
    const shopifyCollections =
      await this.accountingService.findAllProductCategory();
    for (const item of items) {
      try {
        const shopifyCollectionIds = item?.productCategories
          ?.map(
            (catId) =>
              shopifyCollections.find((c) => c._id === catId)?.shopifyId,
          )
          ?.filter((shopifyId) => shopifyId !== undefined);
        await this.shopifyService.createItemProduct(
          user,
          item,
          shopifyCollectionIds,
        );
      } catch (error) {
        this.logger.error(
          'Failed to create Shopify product for item ID ' + item._id + ':',
          error,
        );
        failedItems.push(item._id);
      }
    }
    if (failedItems.length > 0) {
      this.logger.warn('Items that failed to create:', failedItems);
    }
    return failedItems;
  }
  async removeDeletedProductsFromMenuItem() {
    const products = await this.accountingService.findDeletedProducts();
    const deletedProductIds = new Set(products.map((product) => product._id));
    const items = await this.itemModel.find();
    const updates = [];
    for (const item of items) {
      if (item.matchedProduct && deletedProductIds.has(item.matchedProduct)) {
        item.matchedProduct = undefined;
        updates.push(item.save());
      }
      if (item.itemProduction?.length > 0) {
        const filteredItemProduction = item.itemProduction.filter(
          (itemProductionItem) =>
            !deletedProductIds.has(itemProductionItem.product),
        );
        if (filteredItemProduction.length !== item.itemProduction.length) {
          item.itemProduction = filteredItemProduction;
          updates.push(item.save());
        }
      }
    }
    await Promise.all(updates);
    this.websocketGateway.emitItemChanged();
  }

  // async updateItemsSlugs() {
  //   const items = await this.getAllIkasItems();
  //   const ikasProducts = await this.IkasService.getAllProducts();
  //   const updatePromises = items.map((item) => {
  //     const ikasProduct = ikasProducts.find(
  //       (product) => product.id === item.ikasId,
  //     );

  //     if (!ikasProduct) {
  //       this.logger.log(
  //         `No matching product found for IkasItem ID: ${item.ikasId}`,
  //       );
  //       return null;
  //     }
  //     return this.itemModel.findByIdAndUpdate(item._id, {
  //       slug: ikasProduct.metaData.slug,
  //     });
  //   });
  //   await Promise.all(updatePromises.filter(Boolean));
  //   this.websocketGateway.emitItemChanged();
  //   return items;
  // }
  async setOrderCategoryOrders() {
    const categories = await this.categoryModel.find();
    let i = 1;
    categories.forEach(async (category, index) => {
      await this.categoryModel.findByIdAndUpdate(category._id, {
        orderCategoryOrder: i,
      });
      i++;
    });
    this.websocketGateway.emitCategoryChanged();
    return categories;
  }
  prunePriceHistory(history: PriceHistory[]): PriceHistory[] {
    const normalizedHistory = history.map((entry) => ({
      ...entry,
      price: Number(entry.price),
    }));

    return normalizedHistory.filter((entry, idx) => {
      if (idx === 0) return true;
      return entry.price !== normalizedHistory[idx - 1].price;
    });
  }

  async removeDublicatesPriceHistory(): Promise<{
    checkedCount: number;
    modifiedCount: number;
    removedDuplicateCount: number;
  }> {
    const items = await this.itemModel.find({ priceHistory: { $exists: true } });
    let modifiedCount = 0;
    let removedDuplicateCount = 0;

    await Promise.all(
      items.map(async (item) => {
        if (!item.priceHistory?.length) {
          return;
        }

        const prunedPriceHistory = this.prunePriceHistory(item.priceHistory);
        const hasChanged =
          prunedPriceHistory.length !== item.priceHistory.length ||
          prunedPriceHistory.some(
            (entry, idx) => entry.price !== item.priceHistory[idx].price,
          );

        if (!hasChanged) {
          return;
        }

        removedDuplicateCount +=
          item.priceHistory.length - prunedPriceHistory.length;
        modifiedCount++;

        await this.itemModel.findByIdAndUpdate(item._id, {
          priceHistory: prunedPriceHistory,
        });
      }),
    );

    if (modifiedCount > 0) {
      await this.websocketGateway.emitItemChanged();
    }

    return {
      checkedCount: items.length,
      modifiedCount,
      removedDuplicateCount,
    };
  }
  async migrateSuggestedDiscounts(): Promise<{ modifiedCount: number }> {
    const res = await this.itemModel.updateMany({}, [
      {
        $set: {
          suggestedDiscount: {
            $switch: {
              branches: [
                {
                  case: { $eq: [{ $type: '$suggestedDiscount' }, 'array'] },
                  then: '$suggestedDiscount',
                },
                {
                  case: {
                    $or: [
                      { $eq: [{ $type: '$suggestedDiscount' }, 'missing'] },
                      { $eq: ['$suggestedDiscount', null] },
                    ],
                  },
                  then: [],
                },
              ],
              default: ['$suggestedDiscount'],
            },
          },
        },
      },
    ]);

    return {
      modifiedCount: (res as any).modifiedCount ?? (res as any).nModified ?? 0,
    };
  }

  async updateProductVisibilityAfterStockChange(
    productId: string,
    changedLocationId: number,
    isOpen: boolean,
  ) {
    const items = await this.itemModel.find({
      matchedProduct: productId,
    });
    // matchedProduct is a 1:1 identity, so campaign records track stock through
    // their itemProduction list instead.
    const popupItemIds =
      await this.customerPopupService.findAutoClosedSelectedItemIds();
    if (popupItemIds.length > 0) {
      const popupItems = await this.itemModel.find({
        _id: { $in: popupItemIds, $nin: items.map((i) => i._id) },
        deleted: { $ne: true },
        'itemProduction.product': productId,
      });
      items.push(...popupItems);
    }
    if (items.length === 0) {
      return;
    }

    const allLocations = await this.locationService.findAllLocations();
    const stocks = await this.accountingService.findProductStock(productId);
    const stockMap = new Map(stocks.map((s) => [s.location, s.quantity]));

    const locationsToCheck = allLocations.filter(
      (loc) =>
        loc._id === changedLocationId ||
        loc.fallbackStockLocation === changedLocationId,
    );

    for (const item of items) {
      const category = await this.findCategoryById(item.category as number);
      if (!category?.disableWhenOutOfStock) {
        continue;
      }

      const locationsToOpen: number[] = [];
      const locationsToClose: number[] = [];

      for (const loc of locationsToCheck) {
        if (!category.locations.includes(loc._id)) continue;

        const ownStock = stockMap.get(loc._id) ?? 0;
        const fallbackStock = stockMap.get(loc.fallbackStockLocation) ?? 0;
        const shouldBeOpen = ownStock > 0 || fallbackStock > 0;
        const isCurrentlyOpen = item.locations.includes(loc._id);

        if (shouldBeOpen && !isCurrentlyOpen) {
          locationsToOpen.push(loc._id);
        } else if (!shouldBeOpen && isCurrentlyOpen) {
          locationsToClose.push(loc._id);
        }
      }

      for (const locationId of locationsToOpen) {
        await this.openItemLocation(item._id, locationId);
      }
      for (const locationId of locationsToClose) {
        await this.closeItemLocation(item._id, locationId);
      }
    }
  }
}
