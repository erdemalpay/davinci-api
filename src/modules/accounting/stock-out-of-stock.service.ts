import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Cron } from '@nestjs/schedule';
import { Model } from 'mongoose';
import { AppWebSocketGateway } from '../websocket/websocket.gateway';
import { ProductStockHistory } from './productStockHistory.schema';
import { Stock } from './stock.schema';
import {
  resolveOutOfStockSince,
  StockHistorySummary,
} from './stock-out-of-stock';

// Stock history in production starts on 2024-08-20.
const HISTORY_START = new Date('2024-08-20T00:00:00.000Z');

/**
 * Keeps Stock.outOfStockSince in step with quantity, so the panel can show
 * how many days a product has been out of stock. It works from the stock
 * history instead of hooking every place that changes stock: the date is the
 * history record that took the quantity to 0, not the time this job ran.
 */
@Injectable()
export class StockOutOfStockService implements OnApplicationBootstrap {
  private readonly logger = new Logger(StockOutOfStockService.name);
  private lastRunAt: Date | null = null;
  private running = false;

  constructor(
    @InjectModel(Stock.name) private readonly stockModel: Model<Stock>,
    @InjectModel(ProductStockHistory.name)
    private readonly productStockHistoryModel: Model<ProductStockHistory>,
    private readonly websocketGateway: AppWebSocketGateway,
  ) {}

  onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    // Fills the field for existing stocks; not awaited so startup is not held.
    void this.reconcileSafely();
  }

  @Cron('0 */10 * * * *')
  async reconcileSafely() {
    if (this.running) return;
    this.running = true;
    try {
      await this.reconcile();
    } catch (error) {
      this.logger.error('Failed to update out-of-stock dates', error);
    } finally {
      this.running = false;
    }
  }

  async reconcile() {
    const startedAt = new Date();

    const cleared = await this.stockModel.updateMany(
      { quantity: { $gt: 0 }, outOfStockSince: { $exists: true } },
      { $unset: { outOfStockSince: 1, outOfStockSinceIsLowerBound: 1 } },
    );

    // Out-of-stock rows without a date, plus those whose product moved since
    // the last run (it may have come in and sold out again in between).
    const missing = await this.stockModel
      .find(
        { quantity: { $lte: 0 }, outOfStockSince: { $exists: false } },
        { product: 1, location: 1 },
      )
      .lean();
    const moved = this.lastRunAt
      ? await this.findOutOfStockRowsChangedSince(this.lastRunAt)
      : [];

    const rows = new Map<string, { product: string; location: number }>();
    for (const row of [...missing, ...moved]) {
      rows.set(String(row._id), {
        product: String(row.product),
        location: Number(row.location),
      });
    }

    let updated = 0;
    if (rows.size > 0) {
      const summaries = await this.summarizeHistory([
        ...new Set([...rows.values()].map((row) => row.product)),
      ]);
      const operations = [...rows.entries()].map(([id, row]) => ({
        updateOne: {
          filter: { _id: id, quantity: { $lte: 0 } },
          update: {
            $set: resolveOutOfStockSince(
              summaries.get(`${row.product}|${row.location}`),
              HISTORY_START,
            ),
          },
        },
      }));
      for (let i = 0; i < operations.length; i += 1000) {
        const result = await this.stockModel.bulkWrite(
          operations.slice(i, i + 1000) as any,
          { ordered: false },
        );
        updated += result.modifiedCount ?? 0;
      }
    }

    this.lastRunAt = startedAt;
    if (cleared.modifiedCount > 0 || updated > 0) {
      this.logger.log(
        `Out-of-stock dates: ${updated} set, ${cleared.modifiedCount} cleared`,
      );
      await this.websocketGateway.emitStockChanged();
    }
  }

  private async findOutOfStockRowsChangedSince(since: Date) {
    const changed = await this.productStockHistoryModel.aggregate([
      { $match: { createdAt: { $gte: since } } },
      { $group: { _id: { product: '$product', location: '$location' } } },
    ]);
    if (changed.length === 0) return [];
    return this.stockModel
      .find(
        {
          quantity: { $lte: 0 },
          $or: changed.map((c) => ({
            product: c._id.product,
            location: c._id.location,
          })),
        },
        { product: 1, location: 1 },
      )
      .lean();
  }

  private async summarizeHistory(products: string[]) {
    const summaries = new Map<string, StockHistorySummary>();
    for (let i = 0; i < products.length; i += 2000) {
      const groups = await this.productStockHistoryModel.aggregate(
        [
          { $match: { product: { $in: products.slice(i, i + 2000) } } },
          {
            $group: {
              _id: { product: '$product', location: '$location' },
              firstRecordAt: { $min: '$createdAt' },
              lastDropAt: {
                $max: {
                  $cond: [
                    {
                      $and: [
                        { $gt: ['$currentAmount', 0] },
                        {
                          $lte: [{ $add: ['$currentAmount', '$change'] }, 0],
                        },
                      ],
                    },
                    '$createdAt',
                    null,
                  ],
                },
              },
            },
          },
        ],
        { allowDiskUse: true },
      );
      for (const group of groups) {
        summaries.set(`${group._id.product}|${group._id.location}`, {
          firstRecordAt: group.firstRecordAt,
          lastDropAt: group.lastDropAt,
        });
      }
    }
    return summaries;
  }
}
