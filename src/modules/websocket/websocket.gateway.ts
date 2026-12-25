import {
  WebSocketGateway as WSGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Server } from 'socket.io';
import { extractRefId } from 'src/utils/tsUtils';
import { Stock } from '../accounting/stock.schema';
import { ButtonCallActionEnum } from '../buttonCall/dto/create-buttonCall.dto';
import { ButtonCall } from '../buttonCall/schemas/buttonCall.schema';
import { Gameplay } from '../gameplay/gameplay.schema';
import { Notification } from '../notification/notification.schema';
import { Collection } from '../order/collection.schema';
import { Order } from '../order/order.schema';
import { RedisKeys } from '../redis/redis.dto';
import { RedisService } from '../redis/redis.service';
import { Table } from '../table/table.schema';
import { User } from '../user/user.schema';

@WSGateway({ path: '/socket.io' })
export class AppWebSocketGateway {
  @WebSocketServer()
  server: Server;

  constructor(private readonly redisService: RedisService) {}

  afterInit() {
    // Disable the default EventEmitter listener limit
    this.server.setMaxListeners(0);
  }
  emitActionChanged() {
    this.server.emit('actionChanged');
  }

  emitActivityChanged() {
    this.server.emit('activityChanged');
  }

  async emitAssetChanged() {
    await this.redisService.reset(RedisKeys.ScreenImages);
    this.server.emit('assetChanged');
  }

  emitAssignmentChanged() {
    this.server.emit('assignmentChanged');
  }

  emitBackInStockChanged() {
    this.server.emit('backInStockChanged');
  }

  async emitAuthorizationChanged() {
    await this.redisService.reset(RedisKeys.Authorizations);
    this.server.emit('authorizationChanged');
  }

  emitMailSubscriptionChanged() {
    this.server.emit('mailSubscriptionChanged');
  }

  emitMailTemplateChanged() {
    this.server.emit('mailTemplateChanged');
  }

  emitMailDraftChanged() {
    this.server.emit('mailDraftChanged');
  }

  emitBrandChanged() {
    this.server.emit('brandChanged');
  }

  emitBreakChanged() {
    this.server.emit('breakChanged');
  }

  emitMiddlemanChanged() {
    this.server.emit('middlemanChanged');
  }

  emitUpstairsDutyChanged() {
    this.server.emit('upstairsDutyChanged');
  }

  emitGameplayTimeChanged() {
    this.server.emit('gameplayTimeChanged');
  }

  async emitBulkProductAndMenuItemChanged() {
    await this.redisService.reset(RedisKeys.AccountingAllProducts);
    await this.redisService.reset(RedisKeys.AccountingProducts);
    await this.redisService.reset(RedisKeys.MenuItems);
    this.server.emit('bulkProductAndMenuItemChanged');
  }

  emitButtonCallChanged(
    buttonCall?: ButtonCall,
    action?: ButtonCallActionEnum,
  ) {
    this.server.emit('buttonCallChanged', {
      location: buttonCall?.location,
      type: buttonCall?.type,
      action,
      tableName: buttonCall?.tableName,
      assignedTo: buttonCall?.assignedTo,
    });
  }

  emitCafeActivityChanged() {
    this.server.emit('cafeActivityChanged');
  }

  emitCashoutChanged() {
    this.server.emit('cashoutChanged');
  }

  async emitCategoryChanged() {
    await this.redisService.reset(RedisKeys.MenuItems);
    await this.redisService.reset(RedisKeys.MenuCategories);
    await this.redisService.reset(RedisKeys.ActiveMenuCategories);
    this.server.emit('categoryChanged');
  }

  emitCheckChanged() {
    this.server.emit('checkChanged');
  }

  emitChecklistChanged() {
    this.server.emit('checklistChanged');
  }

  emitCheckoutControlChanged() {
    this.server.emit('checkoutControlChanged');
  }

  emitCollectionChanged(collection: Collection) {
    this.server.emit('collectionChanged', { collection });
  }

  emitConsumerChanged() {
    this.server.emit('consumerChanged');
  }

  emitCountChanged() {
    this.server.emit('countChanged');
  }

  emitCountListChanged() {
    this.server.emit('countListChanged');
  }

  // Carries the created orders so that panels add them to what they have
  // instead of everyone reloading the day's orders.
  emitCreateMultipleOrder(
    user: User,
    table: Table,
    locationId: number,
    kitchenIds: string[],
    orders: Order[] = [],
  ) {
    this.server.emit('createMultipleOrder', {
      user,
      table,
      locationId,
      kitchenIds,
      orders,
    });
  }

  emitDisabledConditionChanged() {
    this.server.emit('disabledConditionChanged');
  }

  async emitDiscountChanged() {
    await this.redisService.reset(RedisKeys.Discounts);
    this.server.emit('discountChanged');
  }

  emitEducationChanged() {
    this.server.emit('educationChanged');
  }

  emitExpenseChanged() {
    this.server.emit('expenseChanged');
  }

  emitExpenseTypeChanged() {
    this.server.emit('expenseTypeChanged');
  }

  emitExpirationCountChanged() {
    this.server.emit('expirationCountChanged');
  }

  emitExpirationListChanged() {
    this.server.emit('expirationListChanged');
  }

  emitFeedbackChanged() {
    this.server.emit('feedbackChanged');
  }

  async emitGameChanged() {
    await this.redisService.reset(RedisKeys.GamesMinimal);
    // Site ve MeepLeo oyun listesi 10 dakika bekletmeden yeniden kurulsun.
    await this.redisService.reset(RedisKeys.ShopifyWebsiteGames);
    await this.redisService.reset(RedisKeys.AssistantCatalog);
    this.server.emit('gameChanged');
  }

  async emitGameplayChanged() {
    await this.redisService.reset(RedisKeys.Tables);
    this.server.emit('gameplayChanged');
  }

  async emitGameplayCreated(gameplay: Gameplay, tableId: Table['id']) {
    await this.redisService.reset(RedisKeys.Tables);

    this.server.emit('gameplayCreated', { gameplay, tableId });
  }

  async emitGameplayUpdated(gameplay: Gameplay) {
    await this.redisService.reset(RedisKeys.Tables);
    this.server.emit('gameplayUpdated', { gameplay });
  }

  async emitGameplayDeleted(gameplay: Gameplay, tableId: Table['id']) {
    await this.redisService.reset(RedisKeys.Tables);

    this.server.emit('gameplayDeleted', { gameplay, tableId });
  }

  emitIkasProductStockChanged() {
    this.server.emit('ikasProductStockChanged');
  }

  emitShopifyProductStockChanged() {
    this.server.emit('shopifyProductStockChanged');
  }

  emitShopifyProductPriceChanged() {
    this.server.emit('shopifyProductPriceChanged');
  }

  emitIncomeChanged() {
    this.server.emit('incomeChanged');
  }

  emitInventoryChanged() {
    this.server.emit('inventoryChanged');
  }

  emitStaffLeaveChanged() {
    this.server.emit('staffLeaveChanged');
  }

  emitGiftTrackingChanged() {
    this.server.emit('giftTrackingChanged');
  }

  async emitItemChanged() {
    await this.redisService.reset(RedisKeys.MenuItems);
    await this.redisService.reset(RedisKeys.AccountingAllProducts);
    await this.redisService.reset(RedisKeys.AccountingProducts);
    this.server.emit('itemChanged');
  }

  emitCustomerPopupChanged() {
    this.server.emit('customerPopupChanged');
  }

  emitEventQrChanged() {
    this.server.emit('eventQrChanged');
  }

  emitEventCalendarChanged() {
    this.server.emit('eventCalendarChanged');
  }

  emitGroupEventChanged() {
    this.server.emit('groupEventChanged');
  }

  async emitKitchenChanged() {
    await this.redisService.reset(RedisKeys.Kitchens);
    this.server.emit('kitchenChanged');
  }

  async emitLocationChanged() {
    await this.redisService.reset(RedisKeys.Locations);
    await this.redisService.reset(RedisKeys.AllLocations);
    await this.redisService.reset(RedisKeys.Tables);
    this.server.emit('locationChanged');
  }

  async emitMembershipChanged() {
    await this.redisService.reset(RedisKeys.Memberships);
    this.server.emit('membershipChanged');
  }

  emitNotificationChanged(notifications: Notification[]) {
    this.server.emit('notificationChanged', { notifications });
  }

  emitNotificationRemoved(notification: Notification) {
    this.server.emit('notificationRemoved', { notification });
  }

  async emitOrderCreated(order: Order) {
    await this.redisService.reset(RedisKeys.Tables);
    const normalizedOrder = {
      ...order.toObject(),
      item: extractRefId(order.item),
      kitchen: extractRefId(order.kitchen),
    };
    this.server.emit('orderCreated', { order: normalizedOrder });
  }

  emitOrderGroupChanged() {
    this.server.emit('orderGroupChanged');
  }

  emitOrderNotesChanged() {
    this.server.emit('orderNotesChanged');
  }

  async emitOrderUpdated(orders: Order[]) {
    await this.redisService.reset(RedisKeys.Tables);
    this.server.emit('orderUpdated', { orders });
  }

  async emitOrderDeleted(order: Order) {
    await this.redisService.reset(RedisKeys.Tables);
    this.server.emit('orderDeleted', { order });
  }

  async emitTodayOrderChanged() {
    await this.redisService.reset(RedisKeys.Tables);
    this.server.emit('todayOrderChanged');
  }

  async emitPageChanged() {
    await this.redisService.reset(RedisKeys.Pages);
    this.server.emit('pageChanged');
  }

  emitPanelSettingsChanged() {
    this.server.emit('panelSettingsChanged');
  }

  emitPaymentChanged() {
    this.server.emit('paymentChanged');
  }

  emitPaymentMethodChanged() {
    this.server.emit('paymentMethodChanged');
  }

  emitPointChanged() {
    this.server.emit('pointChanged');
  }

  emitPointHistoryChanged() {
    this.server.emit('pointHistoryChanged');
  }

  emitLoyaltyChanged() {
    this.server.emit('loyaltyChanged');
  }

  emitFavoritesChanged() {
    this.server.emit('favoritesChanged');
  }

  emitPopularChanged() {
    this.server.emit('popularChanged');
  }

  emitProductCategoryChanged() {
    this.server.emit('productCategoryChanged');
  }

  async emitProductChanged() {
    await this.redisService.reset(RedisKeys.AccountingAllProducts);
    await this.redisService.reset(RedisKeys.AccountingProducts);
    this.server.emit('productChanged');
  }

  emitProductStockHistoryChanged() {
    this.server.emit('productStockHistoryChanged');
  }

  emitReservationChanged() {
    this.server.emit('reservationChanged');
  }

  emitRewardChanged() {
    this.server.emit('rewardChanged');
  }

  emitTournamentChanged() {
    this.server.emit('tournamentChanged');
  }

  emitFairChanged() {
    this.server.emit('fairChanged');
  }

  emitRetailerChanged() {
    this.server.emit('retailerChanged');
  }

  emitServiceChanged() {
    this.server.emit('serviceChanged');
  }

  emitShiftChangeRequestChanged() {
    this.server.emit('shiftChangeRequestChanged');
  }

  async emitShiftChanged() {
    await this.redisService.reset(RedisKeys.Shifts);
    this.server.emit('shiftChanged');
  }

  async emitSingleTableChanged(table: Partial<Table>) {
    await this.redisService.reset(RedisKeys.Tables);
    this.server.emit('singleTableChanged', { table });
  }

  // With stocks, panels update those rows instead of reloading every stock.
  async emitStockChanged(stocks?: Stock[]) {
    await this.redisService.reset(RedisKeys.AccountingStocks);
    const changed = stocks?.filter(Boolean) ?? [];
    if (!changed.length) {
      this.server.emit('stockChanged');
      return;
    }
    this.server.emit('stockChanged', {
      stocks: changed.map((stock) => ({
        _id: stock._id,
        product: extractRefId(stock.product),
        location: stock.location,
        quantity: stock.quantity,
        revision: stock.revision ?? 0,
        // The panel replaces the row with this, so keep the depot's date.
        outOfStockSince: stock.outOfStockSince,
        outOfStockSinceIsLowerBound: stock.outOfStockSinceIsLowerBound,
      })),
    });
  }
  async emitStockAdded(stock: Stock) {
    await this.redisService.reset(RedisKeys.AccountingStocks);
    this.server.emit('stockAdded', { stock });
  }

  async emitTableChanged(table: Table) {
    await this.redisService.reset(RedisKeys.Tables);
    this.server.emit('tableChanged', { table });
  }
  async emitTableDeleted(table: Table) {
    await this.redisService.reset(RedisKeys.Tables);
    this.server.emit('tableDeleted', { table });
  }

  async emitTableCreated(table: Table) {
    await this.redisService.reset(RedisKeys.Tables);

    this.server.emit('tableCreated', { table });
  }
  async emitTableClosed(table: Table) {
    await this.redisService.reset(RedisKeys.Tables);
    this.server.emit('tableClosed', { table });
  }

  emitTaskTrackChanged() {
    this.server.emit('taskTrackChanged');
  }

  emitReleaseNoteChanged() {
    this.server.emit('releaseNoteChanged');
  }

  emitUpperCategoryChanged() {
    this.server.emit('upperCategoryChanged');
  }

  async emitUserChanged() {
    await this.redisService.reset(RedisKeys.Users);
    await this.redisService.reset(RedisKeys.MinimalUsers);
    this.server.emit('userChanged');
  }

  emitVendorChanged() {
    this.server.emit('vendorChanged');
  }

  emitVisitChanged() {
    this.server.emit('visitChanged');
  }

  emitQrCodeChanged() {
    this.server.emit('qrCodeChanged');
  }
}
