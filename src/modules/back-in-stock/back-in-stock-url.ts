// Subscriptions store the shop's myshopify.com domain. Customers should land
// on the store's own domain, so map the shops that have one.
const STOREFRONT_DOMAINS: Record<string, string> = {
  'qu3yde-0z.myshopify.com': 'kutuoyunual.com',
};

export function backInStockProductUrl(shop: string, productUrl: string) {
  const domain = STOREFRONT_DOMAINS[shop?.toLowerCase()] ?? shop;
  return `https://${domain}${productUrl}`;
}
