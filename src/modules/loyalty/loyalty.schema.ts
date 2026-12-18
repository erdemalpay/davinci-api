import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';
import { purifySchema } from 'src/lib/purifySchema';

// Online (kutuoyunual.com) loyalty points. Kept apart from the cafe points in
// the point module: an account belongs to a Shopify customer, 1 point = 1 TL.

export enum LoyaltyTransactionType {
  EARN = 'EARN', // order fulfilled
  EARN_REVERSAL = 'EARN_REVERSAL', // order refunded or cancelled
  REDEEM = 'REDEEM', // points turned into a coupon
  COUPON_RETURN = 'COUPON_RETURN', // the order that used the coupon was cancelled
  MANUAL = 'MANUAL', // added or removed from the panel
}

export enum LoyaltyCouponStatus {
  ACTIVE = 'ACTIVE',
  USED = 'USED',
  EXPIRED = 'EXPIRED',
  RETURNED = 'RETURNED',
}

@Schema({ _id: false })
export class LoyaltyAccount extends Document {
  @Prop({ type: Number })
  _id: number;

  @Prop({ required: true, type: String, unique: true, index: true })
  shopifyCustomerId: string;

  @Prop({ type: String })
  email: string;

  @Prop({ type: String })
  name: string;

  // Can go below zero when points already spent are taken back by a refund.
  @Prop({ required: true, type: Number, default: 0 })
  balance: number;

  @Prop({ required: true, type: Number, default: 0 })
  totalEarned: number;

  @Prop({ required: true, type: Number, default: 0 })
  totalRedeemed: number;

  @Prop({ type: Date, default: Date.now })
  createdAt: Date;

  @Prop({ type: Date, default: Date.now })
  updatedAt: Date;
}

export const LoyaltyAccountSchema =
  SchemaFactory.createForClass(LoyaltyAccount);
purifySchema(LoyaltyAccountSchema);

@Schema({ _id: false })
export class LoyaltyTransaction extends Document {
  @Prop({ type: Number })
  _id: number;

  @Prop({ required: true, type: Number, ref: LoyaltyAccount.name, index: true })
  account: number;

  @Prop({ required: true, type: String, index: true })
  shopifyCustomerId: string;

  @Prop({ required: true, type: String, enum: LoyaltyTransactionType })
  type: LoyaltyTransactionType;

  // Signed: positive adds points, negative removes them.
  @Prop({ required: true, type: Number })
  change: number;

  @Prop({ required: true, type: Number })
  balanceAfter: number;

  @Prop({ type: String })
  shopifyOrderId?: string;

  @Prop({ type: String })
  shopifyOrderName?: string;

  // Order amount the points were calculated from (EARN).
  @Prop({ type: Number })
  orderAmount?: number;

  // Earn rate (%) in use when the points were earned (EARN).
  @Prop({ type: Number })
  rate?: number;

  @Prop({ type: String })
  couponCode?: string;

  @Prop({ type: String })
  note?: string;

  // Panel user for MANUAL, 'customer' for REDEEM, 'shopify' for webhooks.
  @Prop({ type: String })
  createdBy?: string;

  @Prop({ type: Date, default: Date.now, index: true })
  createdAt: Date;
}

export const LoyaltyTransactionSchema =
  SchemaFactory.createForClass(LoyaltyTransaction);
// A webhook retry must never pay the same order twice. One index per type:
// MongoDB 5.0 rejects `$in` in a partial filter, and then the index is
// silently missing.
LoyaltyTransactionSchema.index(
  { shopifyOrderId: 1 },
  {
    name: 'earn_once_per_order',
    unique: true,
    partialFilterExpression: { type: LoyaltyTransactionType.EARN },
  },
);
// Coupons returned from the panel have no order, so only rows with one count.
LoyaltyTransactionSchema.index(
  { shopifyOrderId: 1, type: 1 },
  {
    name: 'coupon_return_once_per_order',
    unique: true,
    partialFilterExpression: {
      type: LoyaltyTransactionType.COUPON_RETURN,
      shopifyOrderId: { $exists: true },
    },
  },
);
purifySchema(LoyaltyTransactionSchema);

@Schema({ _id: false })
export class LoyaltyCoupon extends Document {
  @Prop({ type: Number })
  _id: number;

  @Prop({ required: true, type: Number, ref: LoyaltyAccount.name, index: true })
  account: number;

  @Prop({ required: true, type: String, index: true })
  shopifyCustomerId: string;

  @Prop({ required: true, type: String, unique: true })
  code: string;

  // TL off the order = points spent.
  @Prop({ required: true, type: Number })
  value: number;

  @Prop({
    required: true,
    type: String,
    enum: LoyaltyCouponStatus,
    index: true,
  })
  status: LoyaltyCouponStatus;

  @Prop({ type: String })
  shopifyDiscountId: string;

  @Prop({ required: true, type: Date })
  expiresAt: Date;

  @Prop({ type: String })
  usedOrderId?: string;

  @Prop({ type: String })
  usedOrderName?: string;

  @Prop({ type: Date })
  usedAt?: Date;

  @Prop({ type: Date, default: Date.now })
  createdAt: Date;
}

export const LoyaltyCouponSchema = SchemaFactory.createForClass(LoyaltyCoupon);
purifySchema(LoyaltyCouponSchema);

export const LOYALTY_SETTINGS_ID = 'default';

// A spending tier: customers who paid at least `minSpend` TL in the tier
// window earn `rate` % on their orders.
@Schema({ _id: false })
export class LoyaltyTier {
  @Prop({ required: true, type: Number })
  minSpend: number;

  @Prop({ required: true, type: Number })
  rate: number;
}

export const LoyaltyTierSchema = SchemaFactory.createForClass(LoyaltyTier);

export const DEFAULT_LOYALTY_TIERS = [
  { minSpend: 0, rate: 1 },
  { minSpend: 5000, rate: 2 },
  { minSpend: 10000, rate: 3 },
  { minSpend: 20000, rate: 4 },
  { minSpend: 40000, rate: 5 },
];

@Schema()
export class LoyaltySettings extends Document {
  @Prop({ type: String, default: LOYALTY_SETTINGS_ID })
  _id: string;

  // When off, no points are earned and no coupons can be created.
  @Prop({ type: Boolean, default: true })
  isActive: boolean;

  // Percent of the order amount (after discounts, without shipping).
  @Prop({ type: Number, default: 3 })
  earnRate: number;

  // Spending tiers (paid amount over the last `tierWindowDays`). When empty,
  // everyone earns `earnRate`.
  @Prop({ type: [LoyaltyTierSchema], default: () => DEFAULT_LOYALTY_TIERS })
  tiers: LoyaltyTier[];

  @Prop({ type: Number, default: 180 })
  tierWindowDays: number;

  // Shopify customer tag that keeps a customer out of the program (corporate
  // buyers with their own discount).
  @Prop({ type: String, default: 'b2b' })
  excludedCustomerTag: string;

  @Prop({ type: Number, default: 30 })
  couponValidityDays: number;

  @Prop({ type: Number, default: 50 })
  minRedeemPoints: number;

  @Prop({ type: String })
  updatedBy?: string;

  @Prop({ type: Date })
  updatedAt?: Date;
}

export const LoyaltySettingsSchema =
  SchemaFactory.createForClass(LoyaltySettings);
purifySchema(LoyaltySettingsSchema);
