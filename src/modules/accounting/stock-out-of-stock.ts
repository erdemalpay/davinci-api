export type StockHistorySummary = {
  // Last time a change took the quantity from above 0 to 0 or below.
  lastDropAt?: Date | null;
  // First history record of this product at this location.
  firstRecordAt?: Date | null;
};

export type OutOfStockSince = {
  outOfStockSince: Date;
  outOfStockSinceIsLowerBound: boolean;
};

/**
 * Decides since when an out-of-stock product has been out of stock at a
 * location. Without a recorded drop it has been out of stock at least since
 * the first record we have of it (or since history began).
 */
export function resolveOutOfStockSince(
  summary: StockHistorySummary | undefined,
  historyStart: Date,
): OutOfStockSince {
  if (summary?.lastDropAt) {
    return {
      outOfStockSince: new Date(summary.lastDropAt),
      outOfStockSinceIsLowerBound: false,
    };
  }
  return {
    outOfStockSince: new Date(summary?.firstRecordAt ?? historyStart),
    outOfStockSinceIsLowerBound: true,
  };
}
