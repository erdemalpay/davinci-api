import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';
import { purifySchema } from 'src/lib/purifySchema';

// Mobil uygulamaya telefon numarasıyla giren müşteri.
@Schema({ _id: false, timestamps: true })
export class CustomerAccount extends Document {
  @Prop({ type: Number })
  _id: number;

  // +905XXXXXXXXX. Numara başka birine geçtiyse eski hesapta boş kalır.
  @Prop({ type: String, unique: true, sparse: true })
  phone?: string;

  @Prop({ type: String })
  previousPhone?: string;

  @Prop({ type: String, required: true })
  name: string;

  @Prop({ type: String, required: true })
  surname: string;

  @Prop({ type: Date, required: true })
  lastSeenAt: Date;

  // Etkinlikteki oyuncu numarası; yalnızca verildiği gün geçerli.
  @Prop({ type: String })
  activityPlayer?: string;

  @Prop({ type: String })
  activityPlayerDate?: string;

  // Uygulamadan sipariş vermesi engellendi.
  @Prop({ type: Boolean })
  isOrderingBlocked?: boolean;
}
export const CustomerAccountSchema =
  SchemaFactory.createForClass(CustomerAccount);
purifySchema(CustomerAccountSchema);

@Schema({ _id: false })
export class CustomerSession extends Document {
  @Prop({ type: Number })
  _id: number;

  @Prop({ type: Number, required: true, index: true })
  customer: number;

  // Anahtarın kendisi saklanmaz; veritabanını gören biri oturum açamaz.
  @Prop({ type: String, required: true, unique: true })
  tokenHash: string;

  @Prop({ type: Date, required: true })
  renewedAt: Date;

  @Prop({ type: Date, required: true })
  expiresAt: Date;
}
export const CustomerSessionSchema =
  SchemaFactory.createForClass(CustomerSession);
CustomerSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
purifySchema(CustomerSessionSchema);

// Numara başına tek kayıt: önce SMS kodu, doğrulanınca ad soyad adımının bileti.
@Schema({ _id: false })
export class CustomerLoginCode extends Document {
  @Prop({ type: String })
  _id: string;

  @Prop({ type: String })
  codeHash?: string;

  @Prop({ type: String })
  ticketHash?: string;

  @Prop({ type: Number, required: true })
  attempts: number;

  @Prop({ type: Date, required: true })
  sentAt: Date;

  @Prop({ type: Date, required: true })
  expiresAt: Date;
}
export const CustomerLoginCodeSchema =
  SchemaFactory.createForClass(CustomerLoginCode);
CustomerLoginCodeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
purifySchema(CustomerLoginCodeSchema);
