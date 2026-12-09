import { Body, Controller, Delete, Get, Logger, Param, Patch, Post, Query, UseInterceptors } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  SHOPIFY_ORDER_CREATED,
  SHOPIFY_ORDER_FULFILLED,
  SHOPIFY_ORDER_REFUNDED_OR_CANCELLED,
  ShopifyWebhookEvent,
} from '../loyalty/loyalty.events';
import { Public } from '../auth/public.decorator';
import { LockInterceptor } from '../lock/lock.interceptor';
import { RaceConditionLockDecorator } from '../lock/race-condition-lock.decorator';
import { RedisKeys } from '../redis/redis.dto';
import { ReqUser } from '../user/user.decorator';
import { User } from '../user/user.schema';
import { CreateAutomaticBxgyDiscountDto, CreateAutomaticOrderDiscountDto, CreateAutomaticProductDiscountDto, CreateBxgyDiscountDto, CreateFreeShippingDiscountDto, CreateOrderDiscountDto, CreateProductDiscountDto, UpdateAutomaticBxgyDiscountDto, UpdateAutomaticOrderDiscountDto, UpdateAutomaticProductDiscountDto, UpdateBxgyDiscountDto, UpdateFreeShippingDiscountDto, UpdateOrderDiscountDto, UpdateProductDiscountDto } from './shopify.dto';
import { SHOPIFY_REQUESTED_ORDER_EDIT_CREATED } from './shopify-requested-edit.events';
import { ShopifyWebhook } from './shopify-webhook.guard';
import { ShopifyService } from './shopify.service';

@Controller('shopify')
export class ShopifyController {
  private readonly logger = new Logger(ShopifyController.name);

  constructor(
    private readonly shopifyService: ShopifyService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  // Other modules (online loyalty points) react to the order webhooks on
  // their own, so they never slow down or break the order processing.
  private emitWebhookEvent(event: string, data: any) {
    if (!data) return;
    const payload: ShopifyWebhookEvent = { data };
    this.eventEmitter.emit(event, payload);
  }

  @Public()
  @Get('/games')
  getGamesForWebSite() {
    return this.shopifyService.getGamesForWebSite();
  }

  @Get('/product')
  getAllProducts() {
    return this.shopifyService.getAllProducts();
  }

  @Get('/order')
  getAllOrders() {
    return this.shopifyService.getAllOrders();
  }

  @Post('/product')
  createProduct(@Body() product: any) {
    return this.shopifyService.createProduct(product);
  }

  @Post('/product-image')
  updateProductImages(
    @Body()
    payload: {
      itemId: number;
    },
  ) {
    return this.shopifyService.updateProductImages(payload.itemId);
  }

  @Patch('/product-stock')
  updateProductStock(
    @Body()
    payload: {
      variantId: string;
      stockLocationId: number;
      stockCount: number;
    },
  ) {
    return this.shopifyService.updateProductStock(
      payload.variantId,
      payload.stockLocationId,
      payload.stockCount,
    );
  }

  @Patch('/product-price')
  updateProductPrice(
    @Body()
    payload: {
      productId: string;
      variantId: string;
      newPrice: number;
    },
  ) {
    return this.shopifyService.updateProductPrice(
      payload.productId,
      payload.variantId,
      payload.newPrice,
    );
  }

  @Get('/customer')
  getCustomersPaginated(
    @Query('page') page = '1',
    @Query('limit') limit = '100',
    @Query('search') search?: string,
  ) {
    return this.shopifyService.getCustomersPaginated(
      parseInt(page, 10),
      parseInt(limit, 10),
      search,
    );
  }

  @Post('/customer/refresh')
  refreshCustomerCache() {
    return this.shopifyService.refreshCustomerCache();
  }

  @Get('/customer/:id')
  getCustomerById(@Param('id') id: string) {
    return this.shopifyService.getCustomerById(id);
  }

  @Get('/collection')
  getAllCollections() {
    return this.shopifyService.getAllCollections();
  }

  @Get('/location')
  getAllLocations() {
    return this.shopifyService.getAllLocations();
  }

  @Get('/webhook')
  getAllWebhooks() {
    return this.shopifyService.getAllWebhooks();
  }

  @Post('/webhook')
  createWebhook(
    @Body()
    payload: {
      callbackUrl: string;
      topic: string;
    },
  ) {
    return this.shopifyService.createWebhook(
      payload.callbackUrl,
      payload.topic,
    );
  }

  @Post('/update-all-stocks')
  updateAllProductStocks() {
    return this.shopifyService.updateAllProductStocks();
  }

  @ShopifyWebhook()
  @Post('/order-create-webhook')
  createOrderWebhook(@Body() data?: any) {
    // Shopify 5 sn içinde 200 alamazsa retry yapıyor ve duplike sipariş oluşuyor.
    // Hemen 200 dönüp işlemi arka planda yapıyoruz.
    // Duplike koruması Order koleksiyonundaki shopifyOrderLineItemId unique index ile sağlanıyor.
    this.shopifyService.orderCreateWebHook(data).catch((error) => {
      this.logger.error('Error in order-create-webhook background processing:', error);
    });
    this.emitWebhookEvent(SHOPIFY_ORDER_CREATED, data);
    return { received: true };
  }

  @ShopifyWebhook()
  @Post('/order-cancel-webhook')
  orderCancelWebHook(@Body() data?: any) {
    this.emitWebhookEvent(SHOPIFY_ORDER_REFUNDED_OR_CANCELLED, data);
    return this.shopifyService.orderCancelWebHook(data);
  }

  @ShopifyWebhook()
  @Post('/order-fulfilled-webhook')
  orderFulfilledWebHook(@Body() data?: any) {
    this.emitWebhookEvent(SHOPIFY_ORDER_FULFILLED, data);
    return this.shopifyService.orderFulfilledWebHook(data);
  }

  @ShopifyWebhook()
  @Post('/order-edit-webhook')
  orderEditWebHook(@Body() data?: any) {
    // Shopify 5 sn içinde 200 alamazsa retry eder; hemen 200 dönüp arka planda işliyoruz.
    this.shopifyService.orderEditWebHook(data).catch((error) => {
      this.logger.error(
        'Error in order-edit-webhook background processing:',
        error,
      );
    });
    return { received: true };
  }

  @Post('/orders/:id/sync')
  @UseInterceptors(LockInterceptor)
  @RaceConditionLockDecorator({
    key: (req) => `${RedisKeys.OrderLock}:shopify:${req.params.id}`,
    ttlSeconds: 10,
  })
  syncOrder(@ReqUser() user: User, @Param('id') id: string) {
    return this.shopifyService.syncShopifyOrder(user, id);
  }

  // Answered right away; StorefrontOrdersService handles it in the background.
  @ShopifyWebhook()
  @Post('/requested-order-edit-webhook')
  requestedOrderEditWebHook(@Body() data?: any) {
    this.emitWebhookEvent(SHOPIFY_REQUESTED_ORDER_EDIT_CREATED, data);
    return { received: true };
  }

  @Post('/discount/refresh')
  refreshDiscountCache() {
    return this.shopifyService.refreshDiscountCache();
  }

  @Get('/discount')
  getDiscounts(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('search') search?: string,
    @Query('status') status?: string,
  ) {
    const pageNum = page ? parseInt(page, 10) : undefined;
    const limitNum = limit ? parseInt(limit, 10) : undefined;
    if (pageNum && limitNum) {
      return this.shopifyService.getDiscountsPaginated(pageNum, limitNum, search, status);
    }
    return this.shopifyService.getDiscounts();
  }

  @Post('/discount')
  createOrderDiscount(@Body() dto: CreateOrderDiscountDto) {
    return this.shopifyService.createOrderDiscount(dto);
  }

  @Post('/discount/automatic')
  createAutomaticOrderDiscount(@Body() dto: CreateAutomaticOrderDiscountDto) {
    return this.shopifyService.createAutomaticOrderDiscount(dto);
  }

  @Patch('/discount/automatic')
  updateAutomaticOrderDiscount(@Body() dto: UpdateAutomaticOrderDiscountDto) {
    return this.shopifyService.updateAutomaticOrderDiscount(dto);
  }

  @Post('/discount/free-shipping')
  createFreeShippingDiscount(@Body() dto: CreateFreeShippingDiscountDto) {
    return this.shopifyService.createFreeShippingDiscount(dto);
  }

  @Patch('/discount/free-shipping')
  updateFreeShippingDiscount(@Body() dto: UpdateFreeShippingDiscountDto) {
    return this.shopifyService.updateFreeShippingDiscount(dto);
  }

  @Patch('/discount')
  updateOrderDiscount(@Body() dto: UpdateOrderDiscountDto) {
    return this.shopifyService.updateOrderDiscount(dto);
  }

  @Post('/discount/product')
  createProductDiscount(@Body() dto: CreateProductDiscountDto) {
    return this.shopifyService.createProductDiscount(dto);
  }

  @Patch('/discount/product')
  updateProductDiscount(@Body() dto: UpdateProductDiscountDto) {
    return this.shopifyService.updateProductDiscount(dto);
  }

  @Post('/discount/product/automatic')
  createAutomaticProductDiscount(@Body() dto: CreateAutomaticProductDiscountDto) {
    return this.shopifyService.createAutomaticProductDiscount(dto);
  }

  @Patch('/discount/product/automatic')
  updateAutomaticProductDiscount(@Body() dto: UpdateAutomaticProductDiscountDto) {
    return this.shopifyService.updateAutomaticProductDiscount(dto);
  }

  @Post('/discount/bxgy')
  createBxgyDiscount(@Body() dto: CreateBxgyDiscountDto) {
    return this.shopifyService.createBxgyDiscount(dto);
  }

  @Patch('/discount/bxgy')
  updateBxgyDiscount(@Body() dto: UpdateBxgyDiscountDto) {
    return this.shopifyService.updateBxgyDiscount(dto);
  }

  @Post('/discount/bxgy/automatic')
  createAutomaticBxgyDiscount(@Body() dto: CreateAutomaticBxgyDiscountDto) {
    return this.shopifyService.createAutomaticBxgyDiscount(dto);
  }

  @Patch('/discount/bxgy/automatic')
  updateAutomaticBxgyDiscount(@Body() dto: UpdateAutomaticBxgyDiscountDto) {
    return this.shopifyService.updateAutomaticBxgyDiscount(dto);
  }

  @Delete('/discount')
  deleteDiscount(@Query('id') id: string) {
    return this.shopifyService.deleteDiscount(id);
  }
}
