// requested_order_edit/created: a buyer asked (from Shopify's own customer
// account pages) to remove unfulfilled items. StorefrontOrdersService decides
// whether that is an instant cancel or a cancel request for the team.
export const SHOPIFY_REQUESTED_ORDER_EDIT_CREATED =
  'shopify.requested_order_edit.created';

// Admin API version that knows RequestedOrderEdit (added in 2026-10).
export const REQUESTED_ORDER_EDIT_API_VERSION = '2026-10';
export const REQUESTED_ORDER_EDIT_WEBHOOK_PATH =
  '/shopify/requested-order-edit-webhook';
