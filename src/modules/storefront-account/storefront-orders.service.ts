import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  OnModuleInit,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { OnEvent } from '@nestjs/event-emitter';
import { Cron } from '@nestjs/schedule';
import { Model } from 'mongoose';
import { staffAlertTemplateSeed } from '../mail/mail.seeder';
import { MailTemplate, MailType } from '../mail/mail.schema';
import { MailService } from '../mail/mail.service';
import {
  NotificationEventType,
  NotificationType,
} from '../notification/notification.dto';
import { NotificationService } from '../notification/notification.service';
import {
  REQUESTED_ORDER_EDIT_API_VERSION,
  REQUESTED_ORDER_EDIT_WEBHOOK_PATH,
  SHOPIFY_REQUESTED_ORDER_EDIT_CREATED,
} from '../shopify/shopify-requested-edit.events';
import { ShopifyService } from '../shopify/shopify.service';
import { RoleEnum } from '../user/user.dto';
import { cleanText, customerGid } from './storefront-account.service';
import {
  OrderReturnItemDto,
  OrderReturnRequestDto,
} from './storefront-account.dto';

// "Siparişlerim" actions on kutuoyunual.com (user decisions 2026-12-03):
// - no shipping label yet (Pax creates the Shopify fulfillment with the
//   label): the customer cancels on their own, refund + restock right away;
// - label created, not delivered: the customer can only send a cancel request;
// - delivered: a return request (Shopify return awaiting approval) within
//   RETURN_DAYS; we pay the return shipping once we approve it.
// Every action alerts the team in the panel and at STAFF_EMAIL.
// Shopify's own customer account also lets buyers request the removal of
// unfulfilled items (RequestedOrderEdit, 2026-10). Those follow the same
// rules (decided 2026-12-04): whole order, no label -> cancelled right away;
// otherwise it becomes a cancel request for the team.

export const RETURN_DAYS = 14;
// Pax reports "delivered" to Shopify; if that never arrives we treat the
// parcel as delivered this many days after the label so the return window
// still opens.
export const ASSUME_DELIVERED_AFTER_DAYS = 7;
export const CANCEL_REQUEST_TAG = 'iptal-talebi';
export const RETURN_REQUEST_TAG = 'iade-talebi';
export const CUSTOMER_CANCELLED_TAG = 'musteri-iptal';
export const STAFF_EMAIL = 'destek@davinciboardgame.com';
const MAX_ORDERS_PER_REQUEST = 50;
const DAY_MS = 24 * 60 * 60 * 1000;

export type OrderStage =
  | 'cancel' // customer can cancel now
  | 'cancel_request' // label exists: customer can ask us to cancel
  | 'cancel_requested' // already asked
  | 'return' // delivered and within the return window
  | 'return_expired' // delivered, window closed
  | 'none';

// Shopify return reason taxonomy ids (returnReasonDefinitions).
export const RETURN_REASONS: Record<
  string,
  { label: string; definitionId: string }
> = {
  damaged: {
    label: 'Hasarlı veya kusurlu geldi',
    definitionId: 'gid://shopify/ReturnReasonDefinition/6',
  },
  wrong_item: {
    label: 'Yanlış ürün gönderildi',
    definitionId: 'gid://shopify/ReturnReasonDefinition/4',
  },
  missing_parts: {
    label: 'Eksik parça var',
    definitionId: 'gid://shopify/ReturnReasonDefinition/3',
  },
  changed_mind: {
    label: 'Fikrimi değiştirdim',
    definitionId: 'gid://shopify/ReturnReasonDefinition/2',
  },
  other: {
    label: 'Diğer',
    definitionId: 'gid://shopify/ReturnReasonDefinition/5',
  },
};

const ORDER_FIELDS = `
  id
  name
  note
  createdAt
  cancelledAt
  displayFinancialStatus
  tags
  currentTotalPriceSet { shopMoney { amount } }
  customer { id displayName defaultEmailAddress { emailAddress } }
  fulfillmentOrders(first: 5) { nodes { deliveryMethod { methodType } } }
  fulfillments(first: 20) {
    id
    status
    deliveredAt
    createdAt
    fulfillmentLineItems(first: 100) {
      nodes { id quantity lineItem { id name image { url } } }
    }
  }
  returns(first: 20) {
    nodes {
      id
      status
      createdAt
      returnLineItems(first: 100) {
        nodes { ... on ReturnLineItem { quantity fulfillmentLineItem { id } } }
      }
    }
  }
`;

const badRequest = (message: string) =>
  new HttpException(message, HttpStatus.BAD_REQUEST);
const notFound = () =>
  new HttpException('Sipariş bulunamadı.', HttpStatus.NOT_FOUND);

export const orderGid = (id: string) => `gid://shopify/Order/${id}`;
const numericId = (gid: unknown) =>
  String(gid ?? '')
    .split('/')
    .pop() ?? '';

const money = (amount: unknown) =>
  `${Number(amount ?? 0).toLocaleString('tr-TR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} TL`;

const istanbulTime = (date: Date) =>
  new Intl.DateTimeFormat('tr-TR', {
    timeZone: 'Europe/Istanbul',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);

export interface ReturnableItem {
  fulfillmentLineItemId: string;
  name: string;
  image: string | null;
  quantity: number;
}

export interface OrderState {
  id: string;
  name: string;
  stage: OrderStage;
  returnDeadline: string | null;
  returnableItems: ReturnableItem[];
  returns: { status: string; createdAt: string }[];
}

/** Pure: what the customer may do with this order right now. */
export function orderState(order: any, now = new Date()): OrderState {
  const fulfillments = (order?.fulfillments ?? []).filter(
    (f: any) => f?.status === 'SUCCESS',
  );
  const returns = (order?.returns?.nodes ?? []).map((r: any) => ({
    status: r.status,
    createdAt: r.createdAt,
  }));
  const base: OrderState = {
    id: numericId(order?.id),
    name: order?.name ?? '',
    stage: 'none',
    returnDeadline: null,
    returnableItems: [],
    returns,
  };
  const financial = order?.displayFinancialStatus;
  if (
    !order ||
    order.cancelledAt ||
    financial === 'REFUNDED' ||
    financial === 'VOIDED'
  ) {
    return base;
  }

  if (fulfillments.length === 0) return { ...base, stage: 'cancel' };

  const isPickup = (order?.fulfillmentOrders?.nodes ?? []).some(
    (fo: any) => fo?.deliveryMethod?.methodType === 'PICK_UP',
  );
  // When was everything delivered? Pick-up orders are handed over when the
  // fulfillment is created.
  let deliveredAt: number | null = 0;
  for (const f of fulfillments) {
    const created = Date.parse(f.createdAt);
    let delivered = f.deliveredAt ? Date.parse(f.deliveredAt) : null;
    if (!delivered && isPickup) delivered = created;
    if (
      !delivered &&
      now.getTime() - created >= ASSUME_DELIVERED_AFTER_DAYS * DAY_MS
    ) {
      delivered = created + ASSUME_DELIVERED_AFTER_DAYS * DAY_MS;
    }
    if (!delivered) {
      deliveredAt = null;
      break;
    }
    deliveredAt = Math.max(deliveredAt, delivered);
  }

  if (deliveredAt === null) {
    const requested = (order.tags ?? []).includes(CANCEL_REQUEST_TAG);
    return {
      ...base,
      stage: requested ? 'cancel_requested' : 'cancel_request',
    };
  }

  const deadline = new Date(deliveredAt + RETURN_DAYS * DAY_MS);
  const returnedQty: Record<string, number> = {};
  for (const r of order?.returns?.nodes ?? []) {
    if (r.status === 'DECLINED' || r.status === 'CANCELED') continue;
    for (const li of r.returnLineItems?.nodes ?? []) {
      const id = li?.fulfillmentLineItem?.id;
      if (id) returnedQty[id] = (returnedQty[id] ?? 0) + (li.quantity ?? 0);
    }
  }
  const returnableItems: ReturnableItem[] = [];
  for (const f of fulfillments) {
    for (const fli of f.fulfillmentLineItems?.nodes ?? []) {
      const quantity = (fli.quantity ?? 0) - (returnedQty[fli.id] ?? 0);
      if (quantity > 0) {
        returnableItems.push({
          fulfillmentLineItemId: numericId(fli.id),
          name: fli.lineItem?.name ?? '',
          image: fli.lineItem?.image?.url ?? null,
          quantity,
        });
      }
    }
  }
  const open = now.getTime() <= deadline.getTime();
  return {
    ...base,
    stage: !open
      ? 'return_expired'
      : returnableItems.length
      ? 'return'
      : 'none',
    returnDeadline: deadline.toISOString(),
    returnableItems: open ? returnableItems : [],
  };
}

const REQUESTED_EDIT_FIELDS = `
  lineItems(first: 100) { nodes { id name currentQuantity } }
  requestedOrderEdits(first: 10) {
    nodes {
      id
      status
      requestedAt
      lineItems {
        removals(first: 100) {
          nodes { quantity resolvedQuantity lineItem { id name } }
        }
      }
    }
  }
`;

export type EditRequestAction = 'none' | 'cancel' | 'request';

export interface EditRequestPlan {
  action: EditRequestAction;
  openRequestIds: string[];
  items: { name: string; quantity: number }[];
  wholeOrder: boolean;
}

/**
 * Pure: what to do with the buyer's open Shopify edit requests. Whole order
 * and no label -> cancel; anything else open -> a cancel request for the
 * team, unless the order already carries one.
 */
export function editRequestPlan(order: any, now = new Date()): EditRequestPlan {
  const open = (order?.requestedOrderEdits?.nodes ?? []).filter(
    (r: any) => r?.status === 'REQUESTED',
  );
  const requested: Record<string, number> = {};
  const items: { name: string; quantity: number }[] = [];
  for (const r of open) {
    for (const rm of r.lineItems?.removals?.nodes ?? []) {
      const quantity = (rm?.quantity ?? 0) - (rm?.resolvedQuantity ?? 0);
      const id = rm?.lineItem?.id;
      if (!id || quantity <= 0) continue;
      requested[id] = (requested[id] ?? 0) + quantity;
      items.push({ name: rm.lineItem.name ?? '', quantity });
    }
  }
  const remaining = (order?.lineItems?.nodes ?? []).filter(
    (li: any) => (li?.currentQuantity ?? 0) > 0,
  );
  const wholeOrder =
    remaining.length > 0 &&
    remaining.every(
      (li: any) => (requested[li.id] ?? 0) >= (li.currentQuantity ?? 0),
    );
  const plan: EditRequestPlan = {
    action: 'none',
    openRequestIds: open.map((r: any) => r.id),
    items,
    wholeOrder,
  };
  const financial = order?.displayFinancialStatus;
  if (
    !items.length ||
    !order ||
    order.cancelledAt ||
    financial === 'REFUNDED' ||
    financial === 'VOIDED'
  ) {
    return plan;
  }
  if (wholeOrder && orderState(order, now).stage === 'cancel') {
    return { ...plan, action: 'cancel' };
  }
  if ((order.tags ?? []).includes(CANCEL_REQUEST_TAG)) return plan;
  return { ...plan, action: 'request' };
}

type StaffAlert = {
  order: any;
  headline: string;
  messageKey: string;
  lines: string[];
};

@Injectable()
export class StorefrontOrdersService implements OnModuleInit {
  private readonly logger = new Logger(StorefrontOrdersService.name);

  constructor(
    private readonly shopifyService: ShopifyService,
    private readonly notificationService: NotificationService,
    private readonly mailService: MailService,
    @InjectModel(MailTemplate.name)
    private readonly mailTemplateModel: Model<MailTemplate>,
  ) {}

  // The template ships with the code, so the database always has it.
  async onModuleInit() {
    try {
      await this.mailTemplateModel.updateOne(
        { _id: staffAlertTemplateSeed._id },
        { $set: staffAlertTemplateSeed },
        { upsert: true },
      );
    } catch (error) {
      this.logger.error('Staff alert mail template could not be saved', error);
    }
    if (process.env.NODE_ENV === 'production') {
      this.ensureEditRequestWebhook().catch((error) =>
        this.logger.error(
          'requested_order_edit webhook could not be subscribed',
          error,
        ),
      );
    }
  }

  /** States of the customer's own orders; others' ids are skipped. */
  async getStates(customerId: string, idsParam: string) {
    const ids = [
      ...new Set(
        String(idsParam ?? '')
          .split(',')
          .map((id) => id.trim())
          .filter((id) => /^\d+$/.test(id)),
      ),
    ].slice(0, MAX_ORDERS_PER_REQUEST);
    if (!ids.length) return { orders: [] };
    const data = await this.shopifyService.adminGraphQL<any>(
      `query StorefrontOrderStates($ids: [ID!]!) {
        nodes(ids: $ids) { ... on Order { ${ORDER_FIELDS} } }
      }`,
      { ids: ids.map(orderGid) },
    );
    const now = new Date();
    const orders = (data?.nodes ?? [])
      .filter((o: any) => o && o.customer?.id === customerGid(customerId))
      .map((o: any) => orderState(o, now));
    return { orders };
  }

  private async ownedOrder(customerId: string, orderId: string) {
    if (!/^\d+$/.test(String(orderId ?? ''))) throw notFound();
    const data = await this.shopifyService.adminGraphQL<any>(
      `query StorefrontOrder($id: ID!) { order(id: $id) { ${ORDER_FIELDS} } }`,
      { id: orderGid(orderId) },
    );
    const order = data?.order;
    if (!order || order.customer?.id !== customerGid(customerId)) {
      throw notFound();
    }
    return order;
  }

  async cancel(customerId: string, orderId: string) {
    const order = await this.ownedOrder(customerId, orderId);
    const state = orderState(order);
    if (state.stage !== 'cancel') {
      throw badRequest(
        state.stage === 'cancel_request' || state.stage === 'cancel_requested'
          ? 'Siparişin kargo etiketi oluştu; iptal talebi gönderebilirsin.'
          : 'Bu sipariş artık iptal edilemiyor.',
      );
    }
    const cancelled = await this.cancelOrder(
      order,
      "Müşteri kutuoyunual.com Siparişlerim'den iptal etti.",
    );
    if (!cancelled) {
      throw badRequest(
        'Sipariş şu an iptal edilemedi. Lütfen destek@davinciboardgame.com adresine yaz.',
      );
    }
    await this.addTags(order.id, [CUSTOMER_CANCELLED_TAG]);
    await this.alertStaff({
      order,
      headline: `Müşteri siparişi iptal etti: ${order.name}`,
      messageKey: 'OnlineOrderCancelled',
      lines: [
        'Sipariş kargo etiketi oluşmadan müşteri tarafından iptal edildi. Ödeme iadesi ve stok iadesi otomatik yapıldı.',
      ],
    });
    return { ok: true, stage: 'none' as OrderStage };
  }

  async requestCancel(customerId: string, orderId: string, noteRaw?: string) {
    const order = await this.ownedOrder(customerId, orderId);
    const state = orderState(order);
    if (state.stage === 'cancel_requested') {
      return { ok: true, stage: state.stage };
    }
    if (state.stage !== 'cancel_request') {
      throw badRequest(
        state.stage === 'cancel'
          ? 'Bu siparişi doğrudan iptal edebilirsin.'
          : 'Bu sipariş için iptal talebi gönderilemiyor.',
      );
    }
    const note = cleanText(noteRaw, 500);
    await this.appendNote(
      order,
      `İptal talebi (${istanbulTime(new Date())})${note ? `: ${note}` : ''}`,
    );
    await this.addTags(order.id, [CANCEL_REQUEST_TAG]);
    await this.alertStaff({
      order,
      headline: `İptal talebi: ${order.name}`,
      messageKey: 'OnlineOrderCancelRequested',
      lines: [
        'Kargo etiketi oluşmuş bir sipariş için müşteri iptal talebi gönderdi. Paket kargoya verilmediyse Pax’ta etiketi silip siparişi iptal edin; verildiyse müşteriye dönün.',
        note ? `Müşteri notu: ${note}` : '',
      ],
    });
    return { ok: true, stage: 'cancel_requested' as OrderStage };
  }

  async requestReturn(
    customerId: string,
    orderId: string,
    dto: OrderReturnRequestDto,
  ) {
    const order = await this.ownedOrder(customerId, orderId);
    const state = orderState(order);
    if (state.stage === 'return_expired') {
      throw badRequest(
        `İade süresi (${RETURN_DAYS} gün) doldu. Bir sorun varsa destek@davinciboardgame.com adresine yaz.`,
      );
    }
    if (state.stage !== 'return') {
      throw badRequest('Bu sipariş için iade talebi gönderilemiyor.');
    }
    const reason = RETURN_REASONS[String(dto?.reason ?? '')];
    if (!reason) throw badRequest('İade sebebini seçmelisin.');
    const note = cleanText(dto?.note, 500);
    if (dto?.reason === 'other' && !note) {
      throw badRequest('Sebebi kısaca yazmalısın.');
    }

    const returnable = new Map(
      state.returnableItems.map((i) => [i.fulfillmentLineItemId, i]),
    );
    const merged = new Map<string, number>();
    for (const item of (dto?.items ?? []) as OrderReturnItemDto[]) {
      const id = String(item?.id ?? '');
      const quantity = Math.floor(Number(item?.quantity));
      if (!returnable.has(id) || !(quantity > 0)) continue;
      merged.set(id, (merged.get(id) ?? 0) + quantity);
    }
    if (!merged.size) throw badRequest('İade edeceğin ürünü seçmelisin.');
    for (const [id, quantity] of merged) {
      if (quantity > returnable.get(id).quantity) {
        throw badRequest('Seçtiğin adet siparişteki adetten fazla.');
      }
    }

    const customerNote = [reason.label, note].filter(Boolean).join(': ');
    const data = await this.shopifyService.adminGraphQL<any>(
      `mutation StorefrontReturn($input: ReturnRequestInput!) {
        returnRequest(input: $input) {
          return { id status }
          userErrors { field message code }
        }
      }`,
      {
        input: {
          orderId: order.id,
          returnLineItems: [...merged].map(([id, quantity]) => ({
            fulfillmentLineItemId: `gid://shopify/FulfillmentLineItem/${id}`,
            quantity,
            returnReasonDefinitionId: reason.definitionId,
            customerNote: customerNote.slice(0, 300),
          })),
        },
      },
    );
    const errors = data?.returnRequest?.userErrors ?? [];
    if (errors.length || !data?.returnRequest?.return) {
      this.logger.error(
        `Return request for ${order.name} failed: ${JSON.stringify(errors)}`,
      );
      throw badRequest(
        'İade talebi şu an gönderilemedi. Lütfen destek@davinciboardgame.com adresine yaz.',
      );
    }
    await this.addTags(order.id, [RETURN_REQUEST_TAG]);
    const itemLines = [...merged].map(
      ([id, quantity]) => `- ${quantity} × ${returnable.get(id).name}`,
    );
    await this.alertStaff({
      order,
      headline: `İade talebi: ${order.name}`,
      messageKey: 'OnlineOrderReturnRequested',
      lines: [
        "Müşteri iade talebi gönderdi. Shopify'da siparişin İadeler bölümünden onaylayın ya da reddedin (onaylanan iadelerde kargo bizden).",
        `Sebep: ${reason.label}`,
        note ? `Müşteri notu: ${note}` : '',
        'Ürünler:',
        ...itemLines,
      ],
    });
    const after = orderState(await this.ownedOrder(customerId, orderId));
    return { ok: true, order: after };
  }

  /** Cancel + restock + refund to the original payment; false on errors. */
  private async cancelOrder(order: any, staffNote: string): Promise<boolean> {
    const data = await this.shopifyService.adminGraphQL<any>(
      `mutation StorefrontCancel($orderId: ID!, $staffNote: String) {
        orderCancel(
          orderId: $orderId
          reason: CUSTOMER
          restock: true
          notifyCustomer: true
          refundMethod: { originalPaymentMethodsRefund: true }
          staffNote: $staffNote
        ) {
          job { id }
          orderCancelUserErrors { field message code }
        }
      }`,
      { orderId: order.id, staffNote },
    );
    const errors = data?.orderCancel?.orderCancelUserErrors ?? [];
    if (errors.length) {
      this.logger.error(
        `Customer cancel of ${order.name} failed: ${JSON.stringify(errors)}`,
      );
      return false;
    }
    return true;
  }

  // ------------------------------------- Shopify buyer-requested order edits

  private readonly editsInProgress = new Set<string>();

  @OnEvent(SHOPIFY_REQUESTED_ORDER_EDIT_CREATED)
  async handleRequestedEditWebhook({ data }: { data: any }) {
    const orderId = numericId(data?.order_id ?? data?.admin_graphql_api_id);
    if (!/^\d+$/.test(orderId)) return;
    await this.processEditRequests(orderId);
  }

  // Backup for missed webhooks (and requests made before this existed).
  @Cron('0 */10 * * * *')
  async sweepEditRequests() {
    if (process.env.NODE_ENV !== 'production') return;
    try {
      const data = await this.shopifyService.adminGraphQL<any>(
        `query OpenRequestedEdits {
          orders(first: 50, query: "requested_order_edit_status:requested") {
            nodes { id }
          }
        }`,
        {},
        undefined,
        REQUESTED_ORDER_EDIT_API_VERSION,
      );
      for (const o of data?.orders?.nodes ?? []) {
        await this.processEditRequests(numericId(o.id));
      }
    } catch (error) {
      this.logger.error('Requested order edit sweep failed', error);
    }
  }

  private async loadOrderWithEdits(orderId: string) {
    const data = await this.shopifyService.adminGraphQL<any>(
      `query StorefrontOrderEdits($id: ID!) {
        order(id: $id) { ${ORDER_FIELDS} ${REQUESTED_EDIT_FIELDS} }
      }`,
      { id: orderGid(orderId) },
      undefined,
      REQUESTED_ORDER_EDIT_API_VERSION,
    );
    return data?.order ?? null;
  }

  async processEditRequests(orderId: string) {
    // The webhook and the sweep may hit the same order at once.
    if (this.editsInProgress.has(orderId)) return;
    this.editsInProgress.add(orderId);
    try {
      const order = await this.loadOrderWithEdits(orderId);
      const plan = editRequestPlan(order);
      if (plan.action === 'none') return;
      const itemLines = plan.items.map((i) => `- ${i.quantity} × ${i.name}`);

      let reason: string;
      if (plan.action === 'cancel') {
        const cancelled = await this.cancelOrder(
          order,
          'Müşteri Shopify hesabından siparişin iptalini istedi; kargo etiketi olmadığı için otomatik iptal edildi.',
        );
        if (cancelled) {
          await this.resolveEditRequests(order, plan.openRequestIds);
          await this.addTags(order.id, [CUSTOMER_CANCELLED_TAG]);
          await this.alertStaff({
            order,
            headline: `Müşteri siparişi iptal etti: ${order.name}`,
            messageKey: 'OnlineOrderCancelled',
            lines: [
              'Müşteri Shopify hesabındaki sipariş sayfasından iptal istedi. Kargo etiketi olmadığı için sipariş otomatik iptal edildi; ödeme iadesi ve stok iadesi yapıldı.',
            ],
          });
          return;
        }
        const fresh = await this.loadOrderWithEdits(orderId);
        if (!fresh || fresh.cancelledAt) return;
        reason =
          'Otomatik iptal denendi ama Shopify iptali kabul etmedi; siparişi elle iptal edin.';
      } else if (!plan.wholeOrder) {
        reason =
          'Müşteri siparişteki bazı ürünlerin çıkarılmasını istedi (kısmi iptal). Kargo etiketi varsa Pax’ta silin; ürünleri Shopify’da siparişi düzenleyerek çıkarın ya da müşteriye dönün.';
      } else {
        reason =
          'Kargo etiketi oluşmuş bir sipariş için müşteri iptal istedi. Paket kargoya verilmediyse Pax’ta etiketi silip siparişi iptal edin; verildiyse müşteriye dönün.';
      }

      await this.appendNote(
        order,
        `İptal talebi, Shopify müşteri hesabından (${istanbulTime(
          new Date(),
        )}): ${plan.items.map((i) => `${i.quantity} × ${i.name}`).join(', ')}`,
      );
      await this.addTags(order.id, [CANCEL_REQUEST_TAG]);
      await this.alertStaff({
        order,
        headline: `İptal talebi: ${order.name}`,
        messageKey: 'OnlineOrderCancelRequested',
        lines: [
          reason,
          "Talep Shopify'da siparişin üstünde açık duruyor; işlem bitince orada çözüldü ya da reddedildi olarak kapatın.",
          'İstenen ürünler:',
          ...itemLines,
        ],
      });
    } catch (error) {
      this.logger.error(
        `Requested order edit of order ${orderId} could not be handled`,
        error,
      );
    } finally {
      this.editsInProgress.delete(orderId);
    }
  }

  private async resolveEditRequests(order: any, ids: string[]) {
    for (const id of ids) {
      try {
        await this.shopifyService.adminGraphQL(
          `mutation StorefrontResolveEdit($input: RequestedOrderEditResolveInput!) {
            requestedOrderEditResolve(input: $input) {
              userErrors { field message }
            }
          }`,
          { input: { id } },
          'requestedOrderEditResolve.userErrors',
          REQUESTED_ORDER_EDIT_API_VERSION,
        );
      } catch (error) {
        // The order is cancelled either way; the request just stays open.
        this.logger.warn(
          `Could not resolve edit request ${id} of ${order.name}: ${error?.message}`,
        );
      }
    }
  }

  // Subscribes requested_order_edit/created next to the existing order
  // webhooks (same host), so no URL has to be configured anywhere.
  private async ensureEditRequestWebhook() {
    const v = REQUESTED_ORDER_EDIT_API_VERSION;
    const data = await this.shopifyService.adminGraphQL<any>(
      `query StorefrontWebhooks {
        webhookSubscriptions(first: 100) { nodes { topic uri } }
      }`,
      {},
      undefined,
      v,
    );
    const subs = data?.webhookSubscriptions?.nodes ?? [];
    if (subs.some((w: any) => w.topic === 'REQUESTED_ORDER_EDIT_CREATED')) {
      return;
    }
    const sibling = subs.find((w: any) =>
      /\/shopify\/order-cancel-webhook$/.test(w.uri ?? ''),
    );
    if (!sibling) {
      this.logger.warn(
        'No order-cancel webhook found; requested_order_edit/created not subscribed',
      );
      return;
    }
    const uri = sibling.uri.replace(
      /\/shopify\/order-cancel-webhook$/,
      REQUESTED_ORDER_EDIT_WEBHOOK_PATH,
    );
    await this.shopifyService.adminGraphQL(
      `mutation StorefrontEditWebhook($sub: WebhookSubscriptionInput!) {
        webhookSubscriptionCreate(
          topic: REQUESTED_ORDER_EDIT_CREATED
          webhookSubscription: $sub
        ) {
          webhookSubscription { id }
          userErrors { field message }
        }
      }`,
      { sub: { uri, format: 'JSON' } },
      'webhookSubscriptionCreate.userErrors',
      v,
    );
    this.logger.log(`Subscribed requested_order_edit/created -> ${uri}`);
  }

  private async addTags(orderGidValue: string, tags: string[]) {
    try {
      await this.shopifyService.adminGraphQL(
        `mutation StorefrontTag($id: ID!, $tags: [String!]!) {
          tagsAdd(id: $id, tags: $tags) { userErrors { field message } }
        }`,
        { id: orderGidValue, tags },
        'tagsAdd.userErrors',
      );
    } catch (error) {
      this.logger.error(`Could not tag ${orderGidValue}`, error);
    }
  }

  private async appendNote(order: any, line: string) {
    try {
      const note = [order.note, line].filter(Boolean).join('\n');
      await this.shopifyService.adminGraphQL(
        `mutation StorefrontNote($input: OrderInput!) {
          orderUpdate(input: $input) { userErrors { field message } }
        }`,
        { input: { id: order.id, note: note.slice(-5000) } },
        'orderUpdate.userErrors',
      );
    } catch (error) {
      this.logger.error(`Could not update the note of ${order.name}`, error);
    }
  }

  // Panel notification (ONLINEORDERREQUEST template recipients, managers if
  // none is set up) and an email to STAFF_EMAIL. Never throws: the customer's
  // action already happened.
  private async alertStaff({ order, headline, messageKey, lines }: StaffAlert) {
    const customerName = order.customer?.displayName ?? '';
    const customerEmail = order.customer?.defaultEmailAddress?.emailAddress;
    const total = money(order.currentTotalPriceSet?.shopMoney?.amount);
    try {
      const templates =
        await this.notificationService.findAllEventNotifications();
      const template = templates.find(
        (n) => n.event === NotificationEventType.ONLINEORDERREQUEST,
      );
      await this.notificationService.createNotification({
        message: {
          key: messageKey,
          params: { order: order.name, customer: customerName, total },
        },
        type: template?.type ?? NotificationType.WARNING,
        createdBy: template?.createdBy,
        selectedUsers: template?.selectedUsers ?? [],
        selectedRoles: template ? template.selectedRoles : [RoleEnum.MANAGER],
        selectedLocations: template?.selectedLocations ?? [],
        seenBy: [],
        event: NotificationEventType.ONLINEORDERREQUEST,
      });
    } catch (error) {
      this.logger.error(`Panel alert for ${order.name} failed`, error);
    }
    try {
      await this.mailService.sendMail({
        to: STAFF_EMAIL,
        mailType: MailType.STAFF_ALERT,
        locale: 'tr',
        variables: {
          headline,
          message: [
            ...lines.filter(Boolean),
            '',
            `Sipariş: ${order.name} (${total})`,
            `Müşteri: ${customerName}${
              customerEmail ? ` <${customerEmail}>` : ''
            }`,
          ].join('\n'),
          ctaText: "Siparişi Shopify'da aç",
          ctaUrl: this.shopifyService.adminOrderUrl(order.id),
        },
      });
    } catch (error) {
      this.logger.error(`Staff email for ${order.name} failed`, error);
    }
  }
}
