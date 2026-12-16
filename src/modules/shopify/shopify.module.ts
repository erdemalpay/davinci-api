import { HttpModule } from '@nestjs/axios';
import { forwardRef, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { createAutoIncrementConfig } from 'src/lib/autoIncrement';
import { UserModule } from 'src/modules/user/user.module';
import { LockModule } from '../lock/lock.module';
import { NotificationModule } from '../notification/notification.module';
import { OrderModule } from '../order/order.module';
import { RedisModule } from '../redis/redis.module';
import { VisitModule } from '../visit/visit.module';
import { WebhookLogModule } from '../webhook-log/webhook-log.module';
import { WebSocketModule } from '../websocket/websocket.module';
import { AccountingModule } from './../accounting/accounting.module';
import { GameModule } from './../game/game.module';
import { LocationModule } from './../location/location.module';
import { MenuModule } from './../menu/menu.module';
import {
  ShopifyDiscount,
  ShopifyDiscountSchema,
} from './shopify-discount.schema';
import { ShopifyController } from './shopify.controller';
import { ShopifyService } from './shopify.service';

@Module({
  imports: [
    WebSocketModule,
    RedisModule,
    LockModule,
    HttpModule,
    forwardRef(() => UserModule),
    LocationModule,
    NotificationModule,
    VisitModule,
    WebhookLogModule,
    forwardRef(() => MenuModule),
    forwardRef(() => OrderModule),
    forwardRef(() => AccountingModule),
    forwardRef(() => GameModule),
    MongooseModule.forFeatureAsync([
      createAutoIncrementConfig(ShopifyDiscount.name, ShopifyDiscountSchema),
    ]),
  ],
  providers: [ShopifyService],
  exports: [ShopifyService],
  controllers: [ShopifyController],
})
export class ShopifyModule {}
