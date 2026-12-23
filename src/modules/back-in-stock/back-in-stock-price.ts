/**
 * Formats a Shopify price ("2999.00") the way back-in-stock emails have
 * always shown it ("2.999,00TL"). Returns undefined when there is no usable
 * price, so the email leaves the price line out.
 */
export function formatBackInStockPrice(
  price: string | number | null | undefined,
): string | undefined {
  if (price === null || price === undefined || price === '') {
    return undefined;
  }
  const amount = Number(price);
  if (!Number.isFinite(amount)) {
    return undefined;
  }
  return `${amount.toLocaleString('tr-TR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}TL`;
}

/**
 * Price variables for the back-in-stock email. compareAtPrice is set only
 * when the variant is on sale (compare-at above the price), so the template
 * shows the regular price struck through before the discounted one.
 */
export function backInStockPrices(
  variant:
    | {
        price?: string | number | null;
        compareAtPrice?: string | number | null;
      }
    | null
    | undefined,
): { price?: string; compareAtPrice?: string } {
  const price = formatBackInStockPrice(variant?.price);
  const onSale =
    price !== undefined &&
    Number(variant?.compareAtPrice) > Number(variant?.price);
  return {
    price,
    compareAtPrice: onSale
      ? formatBackInStockPrice(variant?.compareAtPrice)
      : undefined,
  };
}

/** Below this many in stock the mail shows the "Hızlı Davranın" note. */
export const BACK_IN_STOCK_LOW_STOCK_LIMIT = 50;

/**
 * 'true' when the variant has stock but fewer than the limit, so the
 * template's urgency note only appears when stock really is limited.
 */
export function backInStockLowStock(
  inventoryQuantity: number | string | null | undefined,
): string | undefined {
  if (inventoryQuantity === null || inventoryQuantity === undefined) {
    return undefined;
  }
  const quantity = Number(inventoryQuantity);
  return Number.isFinite(quantity) &&
    quantity > 0 &&
    quantity < BACK_IN_STOCK_LOW_STOCK_LIMIT
    ? 'true'
    : undefined;
}
