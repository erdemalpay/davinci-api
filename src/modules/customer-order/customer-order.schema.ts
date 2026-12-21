import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';
import { purifySchema } from 'src/lib/purifySchema';

// Bağlantı koptuğunda yeniden gönderilen siparişi tanımak için.
@Schema({ _id: false })
export class CustomerOrderRequest extends Document {
  // "<müşteri>:<requestId>"
  @Prop({ type: String })
  _id: string;

  @Prop({ type: Date, required: true, expires: '2d' })
  createdAt: Date;
}
export const CustomerOrderRequestSchema =
  SchemaFactory.createForClass(CustomerOrderRequest);
purifySchema(CustomerOrderRequestSchema);
