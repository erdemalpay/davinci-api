import { Module } from '@nestjs/common';
import { MailModule } from '../mail/mail.module';
import { NotificationModule } from '../notification/notification.module';
import { ShopifyAppProxyGuard } from '../shopify/shopify-app-proxy.guard';
import { ShopifyModule } from '../shopify/shopify.module';
import { StorefrontAccountController } from './storefront-account.controller';
import { StorefrontAccountService } from './storefront-account.service';
import { StorefrontOrdersService } from './storefront-orders.service';
import { StorefrontReviewsService } from './storefront-reviews.service';

@Module({
  imports: [ShopifyModule, MailModule, NotificationModule],
  providers: [
    StorefrontAccountService,
    StorefrontReviewsService,
    StorefrontOrdersService,
    ShopifyAppProxyGuard,
  ],
  controllers: [StorefrontAccountController],
})
export class StorefrontAccountModule {}
