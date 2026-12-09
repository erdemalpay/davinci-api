import { OrderStatus } from '../order/order.dto';

export type SyncShopifyLine = {
  /** Çıplak sayı — order.shopifyOrderLineItemId veritabanında öyle saklanıyor. */
  lineItemId: string;
  currentQuantity: number;
  /** Satır iade edilirken "stoka geri ekle" seçildiyse true. */
  isRestocked: boolean;
};

export type SyncPanelRow = {
  shopifyOrderLineItemId?: string;
  quantity: number;
  status: string;
};

// getOrderForSync GraphQL cevabı.
export type ShopifySyncOrder = {
  netPaymentSet: { shopMoney: { amount: string } };
  lineItems: { edges: { node: { id: string; currentQuantity: number } }[] };
  refunds: {
    refundLineItems: {
      edges: { node: { restockType: string; lineItem: { id: string } } }[];
    };
  }[];
};

export type OrderSyncPlan = {
  cancels: { lineItemId: string; quantity: number; restock: boolean }[];
  additions: { lineItemId: string; quantity: number }[];
};

// Panel satırlarını Shopify'daki güncel adetlere eşitlemek için gereken
// iptal ve eklemeleri çıkarır. shopifyOrderLineItemId tekil olduğundan her
// Shopify satırının panelde en fazla bir kaydı vardır.
export const planOrderSync = (
  shopifyLines: SyncShopifyLine[],
  panelRows: SyncPanelRow[],
): OrderSyncPlan => {
  const rowsByLineItemId = new Map(
    panelRows
      .filter((row) => row.shopifyOrderLineItemId)
      .map((row) => [row.shopifyOrderLineItemId, row]),
  );
  const plan: OrderSyncPlan = { cancels: [], additions: [] };

  for (const line of shopifyLines) {
    const row = rowsByLineItemId.get(line.lineItemId);

    if (!row) {
      if (line.currentQuantity > 0) {
        plan.additions.push({
          lineItemId: line.lineItemId,
          quantity: line.currentQuantity,
        });
      }
      continue;
    }

    const extraQuantity = row.quantity - line.currentQuantity;
    if (row.status !== OrderStatus.CANCELLED && extraQuantity > 0) {
      plan.cancels.push({
        lineItemId: line.lineItemId,
        quantity: extraQuantity,
        restock: line.isRestocked,
      });
    }
  }

  return plan;
};
