import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Post,
  Query,
} from '@nestjs/common';
import { ShopifyAppProxy } from '../shopify/shopify-app-proxy.guard';
import { StorefrontBackInStockDto } from './back-in-stock.dto';
import { StorefrontBackInStockService } from './storefront-back-in-stock.service';

// kutuoyunual.com/apps/dv/back-in-stock → "Gelince haber ver" on sold-out
// products. Signed by Shopify; logged_in_customer_id is set only for a
// logged-in customer (guests type their email).
@Controller('storefront/back-in-stock')
export class StorefrontBackInStockController {
  constructor(private readonly service: StorefrontBackInStockService) {}

  @ShopifyAppProxy()
  @Get()
  @Header('Content-Type', 'application/json')
  @Header('Cache-Control', 'no-store')
  status(
    @Query('logged_in_customer_id') customerId: string,
    @Query('variantId') variantId: string,
  ) {
    return this.service.status(customerId, variantId);
  }

  @ShopifyAppProxy()
  @Post('/subscribe')
  @HttpCode(200)
  @Header('Content-Type', 'application/json')
  @Header('Cache-Control', 'no-store')
  subscribe(
    @Query('logged_in_customer_id') customerId: string,
    @Body() dto: StorefrontBackInStockDto,
  ) {
    return this.service.subscribe(customerId, dto?.variantId, dto?.email);
  }

  @ShopifyAppProxy()
  @Post('/cancel')
  @HttpCode(200)
  @Header('Content-Type', 'application/json')
  @Header('Cache-Control', 'no-store')
  cancel(
    @Query('logged_in_customer_id') customerId: string,
    @Body() dto: StorefrontBackInStockDto,
  ) {
    return this.service.cancel(customerId, dto?.variantId, dto?.email);
  }
}
