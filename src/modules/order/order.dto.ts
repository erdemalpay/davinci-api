import { Type } from 'class-transformer';
import { PartialType } from '@nestjs/swagger';
import {
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsDate,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  ValidateNested,
} from 'class-validator';
import {
  Order,
  ShopifyAddress,
  ShopifyCustomer,
  TrendyolCustomer,
} from './order.schema';

/** Sentinel value the frontend sends as a fake `category` filter option
 * to request items where `isDaVinciGame` is true. Must match the value
 * used in the frontend's category filter options. */
export const DAVINCI_GAME_CATEGORY_FILTER_VALUE = 'davinci-games';

/** Same as above for items where `isNeotroyGame` is true. */
export const NEOTROY_GAME_CATEGORY_FILTER_VALUE = 'neotroy-games';

export class OrderCollectionItemDto {
  @IsNumber()
  order: number;

  @IsNumber()
  paidQuantity: number;
}

export class IkasCustomerDto {
  @IsString()
  id: string;

  @IsOptional()
  @IsString()
  firstName?: string;

  @IsOptional()
  @IsString()
  lastName?: string;

  @IsOptional()
  @IsString()
  email?: string;

  @IsOptional()
  @IsString()
  phone?: string;

  @IsNumber()
  location: number;
}

export class CreateOrderDto {
  @IsNumber()
  location: number;

  @IsNumber()
  item: number;

  @IsOptional()
  @IsNumber()
  table?: number;

  @IsNumber()
  quantity: number;

  @IsString()
  status: string;

  @IsOptional()
  @IsString()
  note?: string;

  @IsNumber()
  unitPrice: number;

  @IsOptional()
  @IsDate()
  createdAt?: Date;

  @IsOptional()
  @IsString()
  createdBy?: string;

  @IsOptional()
  @IsDate()
  preparedAt?: Date;

  @IsOptional()
  @IsDate()
  confirmedAt?: Date;

  @IsOptional()
  @IsString()
  confirmedBy?: string;

  @IsOptional()
  @IsString()
  preparedBy?: string;

  @IsOptional()
  @IsDate()
  deliveredAt?: Date;

  @IsOptional()
  @IsString()
  deliveredBy?: string;

  @IsOptional()
  @IsDate()
  cancelledAt?: Date;

  @IsOptional()
  @IsString()
  cancelledBy?: string;

  @IsNumber()
  paidQuantity: number;

  @IsOptional()
  @IsNumber()
  discount?: number;

  @IsOptional()
  @IsNumber()
  discountPercentage?: number;

  @IsOptional()
  @IsNumber()
  discountAmount?: number;

  @IsOptional()
  @IsNumber()
  division?: number;

  @IsOptional()
  @IsBoolean()
  isOnlinePrice?: boolean;

  @IsOptional()
  @IsBoolean()
  isOnlineSale?: boolean; //cafeOrder isOnlineSale olarak değiştirildi

  @IsOptional()
  @IsBoolean()
  isReturned?: boolean;

  @IsOptional()
  @IsNumber()
  stockLocation?: number;

  @IsOptional()
  discountNote?: string | string[];

  @IsOptional()
  @IsString()
  kitchen?: string;

  @IsOptional()
  @IsString()
  stockNote?: string;

  @IsOptional()
  @IsString()
  paymentMethod?: string;

  @IsOptional()
  @IsDate()
  tableDate?: Date;

  @IsOptional()
  @IsString()
  ikasId?: string;

  @IsOptional()
  @IsString()
  shopifyOrderId?: string;

  @IsOptional()
  @IsString()
  shopifyOrderLineItemId?: string;

  @IsOptional()
  @IsString()
  shopifyFulfillmentOrderId?: string;

  @IsOptional()
  @IsString()
  shopifyFulfillmentId?: string;

  activityTableName?: string;

  @IsOptional()
  @IsString()
  activityPlayer?: string;

  // Yalnızca müşteri uygulaması siparişlerinde, sunucu doldurur.
  customerAccount?: number;
  customerName?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => IkasCustomerDto)
  ikasCustomer?: IkasCustomerDto;

  @IsOptional()
  @IsBoolean()
  isIkasCustomerPicked?: boolean;

  @IsOptional()
  @IsString()
  shopifyCustomer?: ShopifyCustomer;
  isShopifyCustomerPicked?: boolean;
  ikasOrderNumber?: string;
  shopifyOrderNumber?: string;

  @IsOptional()
  @IsBoolean()
  isShopifyPickUp?: boolean;

  @IsOptional()
  @IsBoolean()
  isShopifyPickUpOrderBrought?: boolean;

  @IsOptional()
  @IsBoolean()
  isPreOrder?: boolean;

  @IsOptional()
  @IsString()
  trendyolOrderId?: string;

  @IsOptional()
  @IsString()
  trendyolOrderNumber?: string;

  @IsOptional()
  @IsString()
  trendyolShipmentPackageId?: string;

  @IsOptional()
  @IsString()
  trendyolLineItemId?: string;

  @IsOptional()
  @IsString()
  hepsiburadaOrderNumber?: string;

  @IsOptional()
  @IsString()
  hepsiburadaLineItemId?: string;

  @IsOptional()
  @IsString()
  hepsiburadaLineItemSku?: string;

  @IsOptional()
  @IsString()
  n11OrderNumber?: string;

  @IsOptional()
  @IsString()
  n11ShipmentPackageId?: string;

  @IsOptional()
  @IsString()
  n11LineItemId?: string;

  @IsOptional()
  @IsString()
  n11ProductId?: string;

  @IsOptional()
  @IsString()
  idefixOrderNumber?: string;

  @IsOptional()
  @IsString()
  idefixShipmentId?: string;

  @IsOptional()
  @IsString()
  idefixLineItemId?: string;

  @IsOptional()
  @IsString()
  amazonOrderNumber?: string;

  @IsOptional()
  @IsString()
  amazonLineItemId?: string;

  @IsOptional()
  trendyolCustomer?: TrendyolCustomer;

  @IsOptional()
  @IsBoolean()
  isTrendyolCustomerPicked?: boolean;

  @IsOptional()
  @IsString()
  taxNumberCompanyName?: string;

  @IsOptional()
  shopifyShippingAddress?: ShopifyAddress;

  @IsOptional()
  shopifyBillingAddress?: ShopifyAddress;
}

export class CreateCollectionDto {
  @IsNumber()
  location: number;

  @IsNumber()
  amount: number;

  @IsString()
  status: string;

  @IsString()
  paymentMethod: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OrderCollectionItemDto)
  orders?: OrderCollectionItemDto[];

  @IsOptional()
  @IsString()
  cancelNote?: string;

  @IsOptional()
  @IsNumber()
  table?: number;

  @IsOptional()
  @IsArray()
  newOrders?: Order[];

  @IsOptional()
  @IsString()
  activityPlayer?: string;

  @IsString()
  @IsOptional()
  createdBy?: string;

  @IsOptional()
  @IsString()
  ikasId?: string;
  shopifyId?: string;

  @IsOptional()
  @IsDate()
  tableDate?: Date;

  @IsOptional()
  @IsString()
  ikasOrderNumber?: string;
  shopifyOrderNumber?: string;

  @IsOptional()
  @IsNumber()
  shopifyShippingAmount?: number;

  @IsOptional()
  @IsNumber()
  shopifyDiscountAmount?: number;

  @IsOptional()
  @IsString()
  trendyolOrderNumber?: string;

  @IsOptional()
  @IsString()
  trendyolShipmentPackageId?: string;

  @IsOptional()
  @IsString()
  hepsiburadaOrderNumber?: string;

  @IsOptional()
  @IsString()
  n11OrderNumber?: string;

  @IsOptional()
  @IsString()
  n11ShipmentPackageId?: string;

  @IsOptional()
  @IsString()
  idefixOrderNumber?: string;

  @IsOptional()
  @IsString()
  idefixShipmentId?: string;

  @IsOptional()
  @IsString()
  amazonOrderNumber?: string;

  @IsOptional()
  @IsString()
  pointUser?: string;

  @IsOptional()
  @IsNumber()
  pointConsumer?: number;
}

export class CreateDiscountDto {
  @IsString()
  name: string;

  @IsOptional()
  @IsNumber()
  percentage?: number;

  @IsOptional()
  @IsNumber()
  amount?: number;

  @IsOptional()
  @IsBoolean()
  isNoteRequired?: boolean;

  @IsOptional()
  @IsBoolean()
  isOnlineOrder?: boolean;

  @IsOptional()
  @IsBoolean()
  isStoreOrder?: boolean;

  @IsOptional()
  @IsBoolean()
  isVisibleOnPaymentScreen?: boolean;

  @IsOptional()
  @IsBoolean()
  isMemberDiscount?: boolean;

  @IsOptional()
  @IsBoolean()
  isCustom?: boolean;

  @IsOptional()
  @IsString()
  status?: string;

  @IsOptional()
  @IsString()
  note?: string;
}

export class UpdateDiscountDto extends PartialType(CreateDiscountDto) {}

export class ApplyOrderDiscountItemDto {
  @IsNumber()
  totalQuantity: number;

  @IsNumber()
  selectedQuantity: number;

  @IsNumber()
  orderId: number;
}

export class ApplyOrderDiscountDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ApplyOrderDiscountItemDto)
  orders: ApplyOrderDiscountItemDto[];

  @IsNumber()
  discount: number;

  @IsOptional()
  @IsNumber()
  discountPercentage?: number;

  @IsOptional()
  @IsNumber()
  discountAmount?: number;

  @IsOptional()
  @IsNumber()
  customDiscountAmount?: number;

  @IsOptional()
  @IsString()
  discountNote?: string;
}

export class CreateRetailerDto {
  @IsString()
  name: string;
}

export class RetailerOrderRequestProductDto {
  @IsString()
  productId: string;

  @IsNumber()
  productDavinciId: number;

  @IsNumber()
  quantity: number;
}

export class RetailerOrderRequestItemDto {
  @IsString()
  _id: string;

  @IsDate()
  @Type(() => Date)
  date: Date;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => RetailerOrderRequestProductDto)
  product: RetailerOrderRequestProductDto[];

  @IsString()
  status: string;
}

export class CreateRetailerOrderRequestDto {
  @IsString()
  tenantSlug: string;

  @IsString()
  projectSlug: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => RetailerOrderRequestItemDto)
  orders: RetailerOrderRequestItemDto[];
}

export class RetailerOrderRequestsQueryDto {
  @IsString()
  tenantSlug: string;

  @IsString()
  projectSlug: string;
}

export class UpdateRetailerOrderRequestStatusDto {
  @IsNumber()
  retailerId: number;

  @IsString()
  status: string;
}

export class UpdateRetailerOrderRequestStatusBySlugsDto {
  @IsString()
  tenantSlug: string;

  @IsString()
  projectSlug: string;

  @IsString()
  status: string;
}

export class AddCollectionToRetailerDto {
  @IsNumber()
  collectionId: number;
}

export class RemoveCollectionFromRetailerDto {
  @IsNumber()
  collectionId: number;
}

export class BulkAddCollectionsToRetailerDto {
  @IsArray()
  @IsNumber({}, { each: true })
  collectionIds: number[];
}

export class BulkRemoveCollectionsFromRetailerDto {
  @IsArray()
  @IsNumber({}, { each: true })
  collectionIds: number[];
}

// Backward compatibility aliases
export type AddOrderToRetailerDto = AddCollectionToRetailerDto;
export type RemoveOrderFromRetailerDto = RemoveCollectionFromRetailerDto;
export type BulkAddOrdersToRetailerDto = BulkAddCollectionsToRetailerDto;
export type BulkRemoveOrdersFromRetailerDto =
  BulkRemoveCollectionsFromRetailerDto;

export enum OrderDiscountStatus {
  DELETED = 'deleted',
}

export enum OrderStatus {
  CONFIRMATIONREQ = 'confirmation_req',
  PENDING = 'pending',
  READYTOSERVE = 'ready_to_serve',
  SERVED = 'served',
  CANCELLED = 'cancelled',
  AUTOSERVED = 'autoserved',
  WASTED = 'wasted',
  RETURNED = 'returned',
}
export enum OrderCollectionStatus {
  PAID = 'paid',
  CANCELLED = 'cancelled',
  RETURNED = 'returned',
}

export class OrderQueryDto {
  @IsOptional()
  @IsString()
  after?: string;

  @IsOptional()
  @IsString()
  before?: string;

  @IsOptional()
  @IsString()
  eliminatedDiscounts?: string;

  @IsOptional()
  @IsString()
  discount?: string;

  @IsOptional()
  @IsString()
  createdBy?: string;

  @IsOptional()
  @IsString()
  preparedBy?: string;

  @IsOptional()
  @IsString()
  deliveredBy?: string;

  @IsOptional()
  @IsString()
  cancelledBy?: string;

  @IsOptional()
  @IsString()
  status?: string;

  @IsOptional()
  @IsString()
  category?: string;

  @IsOptional()
  @IsString()
  location?: string;

  @IsOptional()
  @IsString()
  stockLocation?: string;

  @IsOptional()
  @IsBoolean()
  isIkasPickUp?: boolean;

  @IsOptional()
  @IsBoolean()
  isShopifyPickUp?: boolean;

  @IsOptional()
  @IsBoolean()
  isPreOrder?: boolean;

  @IsOptional()
  @IsString()
  hasTaxNumberCompanyName?: string;

  @IsOptional()
  @IsString()
  salesChannel?: string;

  @IsOptional()
  @IsString()
  item?: string;

  @IsOptional()
  @IsString()
  hepsiburadaOrderNumber?: string;

  @IsOptional()
  @IsString()
  hepsiburadaLineItemId?: string;

  @IsOptional()
  @IsString()
  hepsiburadaLineItemSku?: string;
}

export class CollectionQueryDto {
  @IsOptional()
  @IsString()
  after?: string;

  @IsOptional()
  @IsString()
  before?: string;

  @IsOptional()
  @IsString()
  location?: string;

  @IsOptional()
  @IsString()
  hepsiburadaOrderNumber?: string;

  @IsOptional()
  @IsBoolean()
  isShopify?: boolean;
}

export class RetailerOrdersQueryDto {
  @IsOptional()
  @IsString()
  after?: string;

  @IsOptional()
  @IsString()
  before?: string;
}

export class ItemPlatformOrdersQueryDto {
  @IsIn(['shopify', 'trendyol', 'hepsiburada'])
  platform: 'shopify' | 'trendyol' | 'hepsiburada';

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  limit?: number;
}

export class SummaryCollectionQueryDto {
  @IsOptional()
  @IsString()
  after?: string;

  @IsOptional()
  @IsString()
  before?: string;

  @IsOptional()
  @IsNumber()
  location?: number;
}

export class CreateOrderNotesDto {
  @IsString()
  note: string;

  @IsOptional()
  @IsArray()
  @IsNumber({}, { each: true })
  categories?: number[];

  @IsOptional()
  @IsArray()
  @IsNumber({}, { each: true })
  items?: number[];

  @IsOptional()
  @IsBoolean()
  isServedWithFood?: boolean;
}

export class CancelIkasOrderDto {
  @IsString()
  ikasId: string;

  @IsNumber()
  quantity: number;
}

export class CancelShopifyOrderDto {
  @IsString()
  shopifyOrderLineItemId: string;

  @IsNumber()
  quantity: number;
}

export class CreatePreOrderShipmentDto {
  @IsArray()
  @ArrayNotEmpty()
  @IsNumber({}, { each: true })
  orderIds: number[];
}

export class CancelTrendyolOrderDto {
  @IsString()
  trendyolLineItemId: string;

  @IsNumber()
  quantity: number;
}

export class CancelHepsiburadaOrderDto {
  @IsString()
  hepsiburadaLineItemId: string;

  @IsNumber()
  quantity: number;
}

export class CancelN11OrderDto {
  @IsString()
  n11LineItemId: string;

  @IsNumber()
  quantity: number;
}

export class CancelIdefixOrderDto {
  @IsString()
  idefixLineItemId: string;

  @IsNumber()
  quantity: number;
}

export class CancelAmazonOrderDto {
  @IsString()
  amazonLineItemId: string;

  @IsNumber()
  quantity: number;
}
