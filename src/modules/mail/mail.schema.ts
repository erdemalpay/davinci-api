import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';
import { purifySchema } from 'src/lib/purifySchema';

export enum MailType {
  BACK_IN_STOCK = 'back_in_stock',
  CUSTOMER_MESSAGE = 'customer_message',
  ORDER_UPDATE = 'order_update',
  CAMPAIGN_ANNOUNCEMENT = 'campaign_announcement',
  TOURNAMENT_REGISTRATION = 'tournament_registration',
  GROUP_EVENT_UPDATE = 'group_event_update',
  STAFF_ALERT = 'staff_alert',
}

export enum SubscriptionStatus {
  ACTIVE = 'active',
  UNSUBSCRIBED = 'unsubscribed',
  BOUNCED = 'bounced',
  COMPLAINED = 'complained',
}

export enum MailDraftStatus {
  DRAFT = 'draft',
  READY = 'ready',
  SENT = 'sent',
  ARCHIVED = 'archived',
}

@Schema({ timestamps: true, _id: false })
export class MailSubscription extends Document {
  @Prop({ type: Number })
  _id: number;

  @Prop({ type: String, required: true, unique: true, lowercase: true })
  email: string;

  @Prop({ type: String })
  name: string;

  @Prop({
    type: [String],
    enum: Object.values(MailType),
  })
  subscribedTypes: MailType[];

  @Prop({
    type: String,
    enum: Object.values(SubscriptionStatus),
    default: SubscriptionStatus.ACTIVE,
  })
  status: SubscriptionStatus;

  @Prop({ type: String })
  userId: string;

  @Prop({ type: String })
  unsubscribeToken: string;

  @Prop({ type: Date })
  subscribedAt: Date;

  @Prop({ type: Date })
  unsubscribedAt: Date;

  @Prop({ type: Object })
  metadata: Record<string, any>;

  @Prop({ type: String })
  locale: string;
}

@Schema({ timestamps: true, _id: false })
export class MailLog extends Document {
  @Prop({ type: Number })
  _id: number;

  @Prop({ type: String, required: true })
  email: string;

  @Prop({ type: String, required: true })
  subject: string;

  @Prop({ type: String, required: true, enum: Object.values(MailType) })
  mailType: MailType;

  @Prop({ type: String })
  messageId: string;

  @Prop({
    type: String,
    enum: ['sent', 'delivered', 'bounced', 'complained', 'failed'],
  })
  status: string;

  @Prop({ type: String })
  errorMessage: string;

  @Prop({ type: Object })
  metadata: Record<string, any>;

  @Prop({ type: Date })
  sentAt: Date;

  @Prop({ type: Date })
  deliveredAt: Date;

  @Prop({ type: Date })
  openedAt: Date;

  @Prop({ type: Date })
  clickedAt: Date;
}

@Schema({ timestamps: true, _id: false })
export class MailTemplate extends Document {
  @Prop({ type: Number })
  _id: number;

  @Prop({ type: String, required: true, unique: true })
  name: string;

  @Prop({ type: String, required: true, enum: Object.values(MailType) })
  mailType: MailType;

  @Prop({ type: String, required: true })
  subject: string;

  @Prop({ type: String, required: true })
  htmlContent: string;

  @Prop({ type: String })
  textContent: string;

  @Prop({ type: [String], default: [] })
  requiredVariables: string[];

  @Prop({ type: Boolean, default: true })
  isActive: boolean;

  @Prop({ type: String })
  locale: string;

  @Prop({ type: Object })
  metadata: Record<string, any>;
}

@Schema({ timestamps: true, _id: false })
export class MailDraft extends Document {
  @Prop({ type: Number })
  _id: number;

  @Prop({ type: String, required: true })
  name: string;

  @Prop({ type: String, required: true, enum: Object.values(MailType) })
  mailType: MailType;

  @Prop({ type: Number })
  templateId: number;

  @Prop({ type: String })
  subject: string;

  @Prop({ type: Object, default: {} })
  variables: Record<string, any>;

  @Prop({ type: [String], default: [] })
  recipients: string[];

  @Prop({
    type: String,
    enum: Object.values(MailDraftStatus),
    default: MailDraftStatus.DRAFT,
  })
  status: MailDraftStatus;

  @Prop({ type: String })
  locale: string;

  @Prop({ type: Object })
  metadata: Record<string, any>;

  @Prop({ type: Date })
  sentAt: Date;
}

export const MailSubscriptionSchema =
  SchemaFactory.createForClass(MailSubscription);
purifySchema(MailSubscriptionSchema);

export const MailLogSchema = SchemaFactory.createForClass(MailLog);
purifySchema(MailLogSchema);

export const MailTemplateSchema = SchemaFactory.createForClass(MailTemplate);
purifySchema(MailTemplateSchema);

export const MailDraftSchema = SchemaFactory.createForClass(MailDraft);
purifySchema(MailDraftSchema);
