import { forwardRef, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { createAutoIncrementConfig } from 'src/lib/autoIncrement';
import { MailModule } from '../mail/mail.module';
import { MenuModule } from '../menu/menu.module';
import { ShopifyModule } from '../shopify/shopify.module';
import { WebSocketModule } from '../websocket/websocket.module';
import { BackInStockController } from './back-in-stock.controller';
import {
  BackInStockSubscription,
  BackInStockSubscriptionSchema,
} from './back-in-stock.schema';
import { BackInStockService } from './back-in-stock.service';
import { StorefrontBackInStockController } from './storefront-back-in-stock.controller';
import { StorefrontBackInStockService } from './storefront-back-in-stock.service';

const mongooseModule = MongooseModule.forFeatureAsync([
  createAutoIncrementConfig(
    BackInStockSubscription.name,
    BackInStockSubscriptionSchema,
  ),
]);

@Module({
  imports: [
    mongooseModule,
    forwardRef(() => ShopifyModule),
    forwardRef(() => MenuModule),
    MailModule,
    WebSocketModule,
  ],
  providers: [BackInStockService, StorefrontBackInStockService],
  controllers: [BackInStockController, StorefrontBackInStockController],
  exports: [BackInStockService],
})
export class BackInStockModule {}
