import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema } from 'mongoose';
import { purifySchema } from 'src/lib/purifySchema';
import { AssistantSource } from './assistant.constants';

export const ASSISTANT_LOG_TTL_SECONDS = 30 * 24 * 60 * 60;

// Asistanın her cevabı. Kişisel veri tutulmaz: IP yok, clientId tarayıcıda üretilen
// anonim kimlik.
@Schema({ _id: false, timestamps: true })
export class AssistantLog extends Document {
  @Prop({ type: Number })
  _id: number;

  @Prop({ required: true, type: String, index: true })
  clientId: string;

  // Aynı sohbetin mesajlarını bir arada okumak için.
  @Prop({ required: false, type: String, index: true })
  conversationId?: string;

  @Prop({ required: true, enum: AssistantSource })
  source: AssistantSource;

  @Prop({ required: false, type: Number })
  location?: number;

  @Prop({ required: true, type: String })
  model: string;

  @Prop({ required: true, type: String })
  userMessage: string;

  @Prop({ required: false, type: String })
  replyText?: string;

  /** { name, input } listesi: talep raporu araç girdilerinden üretilir. */
  @Prop({ required: false, type: [MongooseSchema.Types.Mixed], default: [] })
  toolCalls: { name: string; input: unknown }[];

  @Prop({ required: false, type: [Number], default: [] })
  shownGameIds: number[];

  @Prop({ required: false, type: [String], default: [] })
  relaxed: string[];

  @Prop({ required: true, type: Boolean, default: false })
  unavailable: boolean;

  /** Konu dışı ya da hiç oyun gösterilemedi. */
  @Prop({ required: true, type: Boolean, default: false, index: true })
  unanswered: boolean;

  @Prop({ required: true, type: Number, default: 0 })
  inputTokens: number;

  @Prop({ required: true, type: Number, default: 0 })
  outputTokens: number;

  @Prop({ required: true, type: Number, default: 0 })
  costUsd: number;

  @Prop({ required: true, type: Number })
  durationMs: number;

  @Prop({ required: false, type: String })
  errorMessage?: string;
}

export const AssistantLogSchema = SchemaFactory.createForClass(AssistantLog);
AssistantLogSchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: ASSISTANT_LOG_TTL_SECONDS },
);
purifySchema(AssistantLogSchema);
