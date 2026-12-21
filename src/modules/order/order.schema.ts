import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';
import { purifySchema } from 'src/lib/purifySchema';
import { PaymentMethod } from '../accounting/paymentMethod.schema';
import { Location } from '../location/location.schema';
import { MenuItem } from '../menu/item.schema';
import { User } from '../user/user.schema';
import { Kitchen } from './../menu/kitchen.schema';
import { Discount } from './discount.schema';
import { roundQuantity } from 'src/lib/quantity';

export class IkasCustomer {
  @Prop({ required: true, type: String })
  id: string;

  @Prop({ required: false, type: String })
  firstName: string;

  @Prop({ required: false, type: String })
  lastName: string;

  @Prop({ required: false, type: String })
  email: string;

  @Prop({ required: false, type: String })
  phone: string;

  @Prop({ required: true, type: Number, ref: Location.name })
  location: number;
}

export class ShopifyCustomer {
  @Prop({ required: true, type: String })
  id: string;

  @Prop({ required: false, type: String })
  firstName: string;

  @Prop({ required: false, type: String })
  lastName: string;

  @Prop({ required: false, type: String })
  email: string;

  @Prop({ required: false, type: String })
  phone: string;

  @Prop({ required: true, type: Number, ref: Location.name })
  location: number;
}

export class ShopifyAddress {
  @Prop({ required: false, type: String })
  name: string;

  @Prop({ required: false, type: String })
  address1: string;

  @Prop({ required: false, type: String })
  address2: string;

  @Prop({ required: false, type: String })
  city: string;

  @Prop({ required: false, type: String })
  province: string;

  @Prop({ required: false, type: String })
  zip: string;

  @Prop({ required: false, type: String })
  country: string;

  @Prop({ required: false, type: String })
  phone: string;

  @Prop({ required: false, type: String })
  company: string;
}

export class TrendyolCustomer {
  @Prop({ required: true, type: String })
  id: string;

  @Prop({ required: false, type: String })
  firstName: string;

  @Prop({ required: false, type: String })
  lastName: string;

  @Prop({ required: false, type: String })
  email: string;

  @Prop({ required: false, type: String })
  phone: string;

  @Prop({ required: true, type: Number, ref: Location.name })
  location: number;
}

@Schema({ _id: false })
export class Order extends Document {
  @Prop({ type: Number })
  _id: number;

  @Prop({ required: true, type: Number, ref: Location.name })
  location: number;

  @Prop({ required: true, type: Number, ref: MenuItem.name })
  item: number;

  @Prop({ required: false, type: String, ref: Kitchen.name })
  kitchen: string;

  @Prop({ required: false, type: Number, ref: 'Table' })
  table: number;

  @Prop({ required: true, type: Number, set: roundQuantity })
  quantity: number;

  @Prop({ required: true, type: String })
  status: string;

  @Prop({ required: false, type: String })
  note: string;

  @Prop({ required: false, type: String })
  activityTableName: string;

  @Prop({ required: false, type: String })
  activityPlayer: string;

  // Mobil uygulamadan müşterinin kendisi verdiyse: hesabı ve adı.
  @Prop({ required: false, type: Number })
  customerAccount?: number;

  @Prop({ required: false, type: String })
  customerName?: string;

  // Ordered "with the food": stays pending until the table's food is ready.
  @Prop({ required: false, type: Boolean })
  waitsForFood: boolean;

  @Prop({ required: true, type: Number })
  unitPrice: number;

  @Prop({ required: false, type: Date })
  confirmedAt: Date;

  @Prop({ required: false, type: String, ref: User.name })
  confirmedBy: string;

  @Prop({ required: true, type: Date })
  createdAt: Date;

  @Prop({ required: true, type: String, ref: User.name })
  createdBy: string;

  @Prop({ required: false, type: Date })
  preparedAt: Date;

  @Prop({ required: false, type: String, ref: User.name })
  preparedBy: string;

  @Prop({ required: false, type: Date })
  deliveredAt: Date;

  @Prop({ required: false, type: String, ref: User.name })
  deliveredBy: string;

  @Prop({ required: false, type: Date })
  cancelledAt: Date;

  @Prop({ required: false, type: String, ref: User.name })
  cancelledBy: string;

  @Prop({ required: true, type: Number, set: roundQuantity })
  paidQuantity: number;

  @Prop({ required: false, type: Boolean })
  isPaymentMade: boolean;

  @Prop({ required: false, type: Number, ref: Discount.name })
  discount?: number;

  @Prop({ required: false, type: Number })
  discountPercentage?: number;

  @Prop({ required: false, type: Number })
  discountAmount?: number;

  @Prop({ required: false, type: String })
  discountNote?: string;

  @Prop({ required: false, type: Number })
  refundAmount?: number;

  @Prop({ required: false, type: String })
  refundNote?: string;

  @Prop({ required: false, type: [String] })
  shopifyRefundIds?: string[];

  @Prop({ required: false, type: Number })
  division?: number;

  @Prop({ required: false, type: Boolean })
  isOnlinePrice: boolean;

  @Prop({ required: false, type: Boolean })
  isOnlineSale: boolean;

  @Prop({ required: false, type: Boolean })
  isReturned: boolean;

  @Prop({ required: false, type: Number, ref: Location.name })
  stockLocation: number;

  @Prop({ required: false, type: String, ref: PaymentMethod.name })
  paymentMethod: string;

  @Prop({ required: false, type: String })
  stockNote: string;

  @Prop({ required: false, type: String })
  ikasId: string;

  @Prop({ required: false, type: String })
  shopifyOrderId: string;

  @Prop({ required: false, type: String })
  shopifyOrderLineItemId: string;

  @Prop({ required: false, type: String })
  ikasOrderNumber: string;

  @Prop({ required: false, type: String })
  shopifyOrderNumber: string;

  @Prop({ required: false, type: String })
  shopifyFulfillmentOrderId: string;

  @Prop({ required: false, type: String })
  shopifyFulfillmentId: string;

  @Prop({ required: true, type: Date })
  tableDate: Date;

  @Prop({ required: false, type: IkasCustomer })
  ikasCustomer: IkasCustomer;

  @Prop({ required: false, type: Boolean })
  isIkasCustomerPicked: boolean;

  @Prop({ required: false, type: ShopifyCustomer })
  shopifyCustomer: ShopifyCustomer;

  @Prop({ required: false, type: Boolean })
  isShopifyCustomerPicked: boolean;

  @Prop({ required: false, type: Boolean })
  isShopifyPickUp: boolean;

  @Prop({ required: false, type: Boolean })
  isShopifyPickUpOrderBrought: boolean;

  /** Gel-al ürününün teslimde verildiği stok yeri; stockLocation'dan farklıysa stok oradan aktarılmıştır. */
  @Prop({ required: false, type: Number })
  shopifyPickUpStockLocation: number;

  @Prop({ required: false, type: Boolean })
  isShipped: boolean;

  @Prop({ required: false, type: Boolean })
  isPreOrder: boolean;

  // Ön sipariş gönderimi için açılan 0 TL kopyanın Shopify sipariş id'si;
  // kopya kargolanınca orijinaldeki bu satır kapatılır.
  @Prop({ required: false, type: String })
  preOrderShipmentShopifyOrderId: string;

  @Prop({ required: false, type: String })
  preOrderShipmentShopifyOrderNumber: string;

  @Prop({ required: false, type: String })
  trendyolOrderId: string;

  @Prop({ required: false, type: String })
  trendyolOrderNumber: string;

  @Prop({ required: false, type: String })
  trendyolShipmentPackageId: string;

  @Prop({ required: false, type: String })
  trendyolLineItemId: string;

  @Prop({ required: false, type: TrendyolCustomer })
  trendyolCustomer: TrendyolCustomer;

  @Prop({ required: false, type: Boolean })
  isTrendyolCustomerPicked: boolean;

  @Prop({ required: false, type: String })
  hepsiburadaOrderNumber: string;

  @Prop({ required: false, type: String })
  hepsiburadaLineItemId: string;

  @Prop({ required: false, type: String })
  hepsiburadaLineItemSku: string;

  // Hepsiburada'nın "kargoya verildi" bildirimi yalnızca paket numarası
  // taşıyor; siparişi bulabilmek için paketlenme bildiriminde buraya yazılır.
  @Prop({ required: false, type: String })
  hepsiburadaPackageNumber: string;

  @Prop({ required: false, type: String })
  n11OrderNumber: string;

  @Prop({ required: false, type: String })
  n11ShipmentPackageId: string;

  // Paket bölünürse n11 yeni orderLineId verir; tekrar oluşturmayı bu engeller.
  @Prop({ required: false, type: String })
  n11LineItemId: string;

  // n11 iadesi satır numarası taşımaz; iade orderNumber + productId ile eşleşir.
  @Prop({ required: false, type: String })
  n11ProductId: string;

  @Prop({ required: false, type: String })
  idefixOrderNumber: string;

  @Prop({ required: false, type: String })
  idefixShipmentId: string;

  // Sevkiyattaki kalem id'si; iade de bu id ile (orderLineId) gelir.
  @Prop({ required: false, type: String })
  idefixLineItemId: string;

  @Prop({ required: false, type: String })
  amazonOrderNumber: string;

  // Amazon sipariş kalemi id'si (orderItemId); tekrar oluşturmayı bu engeller.
  @Prop({ required: false, type: String })
  amazonLineItemId: string;

  @Prop({ required: false, type: Number, ref: 'Retailer' })
  retailer?: number;

  @Prop({ required: false, type: String })
  taxNumberCompanyName?: string;

  @Prop({ required: false, type: ShopifyAddress })
  shopifyShippingAddress?: ShopifyAddress;

  @Prop({ required: false, type: ShopifyAddress })
  shopifyBillingAddress?: ShopifyAddress;
}

export const OrderSchema = SchemaFactory.createForClass(Order);
OrderSchema.index(
  { ikasId: 1 },
  { partialFilterExpression: { ikasId: { $type: 'string' } } },
);
OrderSchema.index(
  { shopifyOrderId: 1 },
  { partialFilterExpression: { shopifyOrderId: { $type: 'string' } } },
);
OrderSchema.index(
  { preOrderShipmentShopifyOrderId: 1 },
  {
    partialFilterExpression: {
      preOrderShipmentShopifyOrderId: { $type: 'string' },
    },
  },
);
OrderSchema.index(
  { shopifyOrderLineItemId: 1 },
  {
    unique: true,
    partialFilterExpression: { shopifyOrderLineItemId: { $type: 'string' } },
  },
);
OrderSchema.index(
  { trendyolLineItemId: 1 },
  {
    unique: true,
    partialFilterExpression: { trendyolLineItemId: { $type: 'string' } },
  },
);
OrderSchema.index(
  { trendyolShipmentPackageId: 1 },
  {
    partialFilterExpression: { trendyolShipmentPackageId: { $type: 'string' } },
  },
);
OrderSchema.index(
  { hepsiburadaOrderNumber: 1 },
  { partialFilterExpression: { hepsiburadaOrderNumber: { $type: 'string' } } },
);
OrderSchema.index(
  { hepsiburadaLineItemId: 1 },
  {
    unique: true,
    partialFilterExpression: { hepsiburadaLineItemId: { $type: 'string' } },
  },
);
OrderSchema.index(
  { hepsiburadaPackageNumber: 1 },
  {
    partialFilterExpression: { hepsiburadaPackageNumber: { $type: 'string' } },
  },
);
OrderSchema.index(
  { n11LineItemId: 1 },
  {
    unique: true,
    partialFilterExpression: { n11LineItemId: { $type: 'string' } },
  },
);
OrderSchema.index(
  { n11OrderNumber: 1 },
  { partialFilterExpression: { n11OrderNumber: { $type: 'string' } } },
);
OrderSchema.index(
  { n11ShipmentPackageId: 1 },
  { partialFilterExpression: { n11ShipmentPackageId: { $type: 'string' } } },
);
OrderSchema.index(
  { idefixLineItemId: 1 },
  {
    unique: true,
    partialFilterExpression: { idefixLineItemId: { $type: 'string' } },
  },
);
OrderSchema.index(
  { idefixShipmentId: 1 },
  { partialFilterExpression: { idefixShipmentId: { $type: 'string' } } },
);
OrderSchema.index(
  { amazonLineItemId: 1 },
  {
    unique: true,
    partialFilterExpression: { amazonLineItemId: { $type: 'string' } },
  },
);
OrderSchema.index(
  { amazonOrderNumber: 1 },
  { partialFilterExpression: { amazonOrderNumber: { $type: 'string' } } },
);
OrderSchema.index({ retailer: 1, tableDate: -1, createdAt: -1 });

// Indexes for frequent queries - optimized to reduce write overhead
// For findQueryOrders() - tableDate range queries with location (most common)
OrderSchema.index({ tableDate: 1, location: 1 });
// For findQueryOrders() - category-filtered reports (item $in [...]); ESR order
// matches the query's sort (createdAt) and range filter (tableDate) so Mongo
// avoids an in-memory sort.
OrderSchema.index({ item: 1, createdAt: -1, tableDate: 1 });
// For findQueryOrders() - location and createdAt sorting (default sort, also covers location-only queries)
OrderSchema.index({ location: 1, createdAt: -1 });
// For findQueryOrders() - status and location queries (frequently used together)
OrderSchema.index({ location: 1, status: 1 });
// For findQueryOrders() - createdBy queries with sorting
OrderSchema.index({ createdBy: 1, createdAt: -1 });
// Mobil uygulamada müşterinin siparişleri; panel siparişleri yer tutmaz.
OrderSchema.index(
  { customerAccount: 1, createdAt: -1 },
  { partialFilterExpression: { customerAccount: { $exists: true } } },
);
// For findQueryOrders() - isIkasPickUp queries (special case)
OrderSchema.index({ ikasCustomer: 1, status: 1 });
// For findSummaryDiscountTotal() - discount queries with date and location
OrderSchema.index({ createdAt: 1, location: 1, discountAmount: 1 });
// Note: item platform sales summary/list queries are covered by the
// { item: 1, createdAt: -1, tableDate: 1 } index above (left-prefix match).

purifySchema(OrderSchema);
