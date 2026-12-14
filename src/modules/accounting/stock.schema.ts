import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';
import { purifySchema } from 'src/lib/purifySchema';
import { Location } from '../location/location.schema';
import { Product } from './product.schema';

@Schema({ _id: false })
export class Stock extends Document {
  @Prop({ type: String })
  _id: string;

  @Prop({ required: true, type: String, ref: Product.name })
  product: Product;

  @Prop({ required: true, type: Number, ref: Location.name })
  location: number;

  @Prop({ required: true, type: Number })
  quantity: number;

  // Increased together with quantity on every order, so panels can tell
  // the latest value when stock events arrive out of order.
  @Prop({ type: Number, default: 0 })
  revision: number;

  // When quantity last dropped to 0 or below; unset while in stock. Kept by
  // StockOutOfStockService from the stock history.
  @Prop({ type: Date })
  outOfStockSince?: Date;

  // True when the history does not show the drop itself, so outOfStockSince
  // is only "at least since" (the first history record we have).
  @Prop({ type: Boolean })
  outOfStockSinceIsLowerBound?: boolean;
}

export const StockSchema = SchemaFactory.createForClass(Stock);

// Compound index for stock queries by product and location
StockSchema.index({ product: 1, location: 1 });
StockSchema.index({ location: 1 });

purifySchema(StockSchema);
