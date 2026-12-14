import { resolveOutOfStockSince } from './stock-out-of-stock';

const HISTORY_START = new Date('2024-08-20T00:00:00.000Z');

describe('resolveOutOfStockSince', () => {
  it('uses the last drop to zero when the history has one', () => {
    const lastDropAt = new Date('2026-11-02T10:00:00.000Z');
    expect(
      resolveOutOfStockSince(
        { lastDropAt, firstRecordAt: new Date('2025-01-01T00:00:00.000Z') },
        HISTORY_START,
      ),
    ).toEqual({
      outOfStockSince: lastDropAt,
      outOfStockSinceIsLowerBound: false,
    });
  });

  it('falls back to the first record as a lower bound', () => {
    const firstRecordAt = new Date('2025-03-01T00:00:00.000Z');
    expect(
      resolveOutOfStockSince(
        { lastDropAt: null, firstRecordAt },
        HISTORY_START,
      ),
    ).toEqual({
      outOfStockSince: firstRecordAt,
      outOfStockSinceIsLowerBound: true,
    });
  });

  it('falls back to the start of history without any record', () => {
    expect(resolveOutOfStockSince(undefined, HISTORY_START)).toEqual({
      outOfStockSince: HISTORY_START,
      outOfStockSinceIsLowerBound: true,
    });
  });
});
