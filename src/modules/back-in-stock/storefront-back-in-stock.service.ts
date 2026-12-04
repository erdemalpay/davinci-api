import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { numericShopifyId } from '../favorites/favorite.service';
import { ShopifyService } from '../shopify/shopify.service';
import {
  BackInStockSubscription,
  SubscriptionStatus,
} from './back-in-stock.schema';
import { BackInStockService } from './back-in-stock.service';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const escapeRegExp = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Same address whatever the letter case (old records keep what was typed). */
export const emailQuery = (email: string) =>
  new RegExp(`^${escapeRegExp(email.trim())}$`, 'i');

export const formatTry = (amount: string | number) =>
  `${Number(amount || 0).toLocaleString('tr-TR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}TL`;

type VariantInfo = {
  variantId: string;
  variantTitle: string;
  variantPrice: string;
  productId: string;
  productTitle: string;
  productUrl: string;
};

// "Gelince haber ver" box on the product page, through the app proxy
// (kutuoyunual.com/apps/dv/back-in-stock). A logged-in customer is always
// notified at their account email; a guest types an email. Product details
// come from Shopify, not from the page.
@Injectable()
export class StorefrontBackInStockService {
  constructor(
    @InjectModel(BackInStockSubscription.name)
    private readonly backInStockModel: Model<BackInStockSubscription>,
    private readonly backInStockService: BackInStockService,
    private readonly shopifyService: ShopifyService,
  ) {}

  /** Account email of the logged-in customer, or the typed one for a guest. */
  async resolveEmail(customerId: string | null, typed?: string) {
    if (customerId) {
      const data = await this.shopifyService.adminGraphQL<any>(
        `query BisCustomer($id: ID!) { customer(id: $id) { email } }`,
        { id: `gid://shopify/Customer/${customerId}` },
      );
      const email = data?.customer?.email;
      if (email) return String(email).trim().toLowerCase();
    }
    const email = String(typed ?? '')
      .trim()
      .toLowerCase();
    if (!EMAIL_RE.test(email)) {
      throw new HttpException(
        'Geçerli bir e-posta adresi yaz.',
        HttpStatus.BAD_REQUEST,
      );
    }
    return email;
  }

  async variantInfo(variantIdParam: string): Promise<VariantInfo> {
    const variantId = numericShopifyId(variantIdParam);
    if (!variantId) {
      throw new HttpException('Ürün bulunamadı.', HttpStatus.BAD_REQUEST);
    }
    const data = await this.shopifyService.adminGraphQL<any>(
      `query BisVariant($id: ID!) {
        productVariant(id: $id) {
          title
          price
          product { id title handle }
        }
      }`,
      { id: `gid://shopify/ProductVariant/${variantId}` },
    );
    const variant = data?.productVariant;
    if (!variant?.product) {
      throw new HttpException('Ürün bulunamadı.', HttpStatus.NOT_FOUND);
    }
    return {
      variantId,
      variantTitle: variant.title || 'Default Title',
      variantPrice: formatTry(variant.price),
      productId: numericShopifyId(variant.product.id) || '',
      productTitle: variant.product.title,
      productUrl: `/products/${variant.product.handle}`,
    };
  }

  async status(customerIdParam: string | undefined, variantIdParam: string) {
    const customerId = numericShopifyId(customerIdParam);
    const variantId = numericShopifyId(variantIdParam);
    if (!customerId || !variantId) return { subscribed: false };
    const email = await this.resolveEmail(customerId);
    const existing = await this.backInStockModel.exists({
      email: emailQuery(email),
      variantId,
      status: SubscriptionStatus.ACTIVE,
    });
    return { subscribed: !!existing };
  }

  async subscribe(
    customerIdParam: string | undefined,
    variantIdParam: string,
    typedEmail?: string,
  ) {
    const customerId = numericShopifyId(customerIdParam);
    const email = await this.resolveEmail(customerId, typedEmail);
    const info = await this.variantInfo(variantIdParam);
    const existing = await this.backInStockModel.exists({
      email: emailQuery(email),
      variantId: info.variantId,
      status: SubscriptionStatus.ACTIVE,
    });
    if (!existing) {
      await this.backInStockService.createSubscription({
        ...info,
        email,
        shop: this.shopifyService.storeDomain(),
        subscribedAt: new Date().toISOString(),
      } as any);
    }
    return { subscribed: true };
  }

  async cancel(
    customerIdParam: string | undefined,
    variantIdParam: string,
    typedEmail?: string,
  ) {
    const customerId = numericShopifyId(customerIdParam);
    const variantId = numericShopifyId(variantIdParam);
    if (!variantId) {
      throw new HttpException('Ürün bulunamadı.', HttpStatus.BAD_REQUEST);
    }
    const email = await this.resolveEmail(customerId, typedEmail);
    const result = await this.backInStockModel.updateMany(
      {
        email: emailQuery(email),
        variantId,
        status: SubscriptionStatus.ACTIVE,
      },
      {
        $set: {
          status: SubscriptionStatus.CANCELLED,
          cancelledAt: new Date(),
        },
      },
    );
    if (result.modifiedCount) this.backInStockService.notifyChanged();
    return { subscribed: false };
  }
}
