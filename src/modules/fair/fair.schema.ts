import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';
import { purifySchema } from 'src/lib/purifySchema';
import { Location } from '../location/location.schema';
import { MenuItem } from '../menu/item.schema';

export enum FairStatus {
  ONGOING = 'ongoing',
  FINISHED = 'finished',
}

export class FairItem {
  @Prop({ required: true, type: Number, ref: MenuItem.name })
  item: number;

  // Fuardaki satış fiyatı
  @Prop({ required: true, type: Number })
  price: number;

  // Fuara götürülen toplam adet; kalan adet fuar lokasyonunun stoğudur
  @Prop({ required: true, type: Number })
  quantity: number;
}

// Fuarın adı ve stoğu kendi lokasyonunda durur
@Schema({ _id: false, timestamps: true })
export class Fair extends Document {
  @Prop({ type: Number })
  _id: number;

  @Prop({ required: true, type: Number, ref: Location.name, unique: true })
  location: number;

  @Prop({
    required: true,
    type: String,
    enum: FairStatus,
    default: FairStatus.ONGOING,
  })
  status: FairStatus;

  @Prop([FairItem])
  items: FairItem[];
}

export const FairSchema = SchemaFactory.createForClass(Fair);
purifySchema(FairSchema);
