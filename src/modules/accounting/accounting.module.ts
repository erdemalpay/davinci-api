import { forwardRef, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { createAutoIncrementConfig } from 'src/lib/autoIncrement';
import { GameModule } from 'src/modules/game/game.module';
import { ActivityModule } from '../activity/activity.module';
import { AssetModule } from '../asset/asset.module';
import { BackInStockModule } from '../back-in-stock/back-in-stock.module';
import { HepsiburadaModule } from '../hepsiburada/hepsiburada.module';
import { IkasModule } from '../ikas/ikas.module';
import { InventoryModule } from '../inventory/inventory.module';
import { Location, LocationSchema } from '../location/location.schema';
import { MailModule } from '../mail/mail.module';
import { MenuModule } from '../menu/menu.module';
import { IdefixModule } from '../idefix/idefix.module';
import { N11Module } from '../n11/n11.module';
import { NotificationModule } from '../notification/notification.module';
import { ShopifyModule } from '../shopify/shopify.module';
import { TrendyolModule } from '../trendyol/trendyol.module';
import { UserModule } from '../user/user.module';
import { VisitModule } from '../visit/visit.module';
import { WebSocketModule } from '../websocket/websocket.module';
import { CheckoutModule } from './../checkout/checkout.module';
import { LocationModule } from './../location/location.module';
import { RedisModule } from './../redis/redis.module';
import { AccountingController } from './accounting.controller';
import { AccountingService } from './accounting.service';
import { Brand, BrandSchema } from './brand.schema';
import { Count, CountSchema } from './count.schema';
import { CountList, CountListSchema } from './countList.schema';
import { Expense, ExpenseSchema } from './expense.schema';
import { ExpenseType, ExpenseTypeSchema } from './expenseType.schema';
import { Payment, PaymentSchema } from './payment.schema';
import { PaymentMethod, PaymentMethodSchema } from './paymentMethod.schema';
import { Product, ProductSchema } from './product.schema';
import {
  ProductCategory,
  ProductCategorySchema,
} from './productCategory.schema';
import {
  ProductStockHistory,
  ProductStockHistorySchema,
} from './productStockHistory.schema';
import { Service, ServiceSchema } from './service.schema';
import { StockOutOfStockService } from './stock-out-of-stock.service';
import { Stock, StockSchema } from './stock.schema';
import { Vendor, VendorSchema } from './vendor.schema';

const mongooseModule = MongooseModule.forFeatureAsync([
  { name: Product.name, useFactory: () => ProductSchema },
  { name: Service.name, useFactory: () => ServiceSchema },
  { name: ExpenseType.name, useFactory: () => ExpenseTypeSchema },
  { name: Brand.name, useFactory: () => BrandSchema },
  { name: Vendor.name, useFactory: () => VendorSchema },
  { name: Stock.name, useFactory: () => StockSchema },
  { name: CountList.name, useFactory: () => CountListSchema },
  { name: Count.name, useFactory: () => CountSchema },
  { name: Location.name, useFactory: () => LocationSchema },
  { name: PaymentMethod.name, useFactory: () => PaymentMethodSchema },
  { name: ProductCategory.name, useFactory: () => ProductCategorySchema },
  createAutoIncrementConfig(Expense.name, ExpenseSchema),
  createAutoIncrementConfig(
    ProductStockHistory.name,
    ProductStockHistorySchema,
  ),
  createAutoIncrementConfig(Payment.name, PaymentSchema),
]);

@Module({
  imports: [
    WebSocketModule,
    mongooseModule,
    ActivityModule,
    forwardRef(() => GameModule),
    CheckoutModule,
    RedisModule,
    AssetModule,
    forwardRef(() => NotificationModule),
    forwardRef(() => UserModule),
    forwardRef(() => VisitModule),
    MailModule,
    forwardRef(() => BackInStockModule),
    forwardRef(() => LocationModule),
    forwardRef(() => IkasModule),
    forwardRef(() => ShopifyModule),
    forwardRef(() => TrendyolModule),
    forwardRef(() => HepsiburadaModule),
    forwardRef(() => N11Module),
    forwardRef(() => IdefixModule),
    forwardRef(() => MenuModule),
    InventoryModule,
  ],
  providers: [AccountingService, StockOutOfStockService],
  exports: [AccountingService],
  controllers: [AccountingController],
})
export class AccountingModule {}
