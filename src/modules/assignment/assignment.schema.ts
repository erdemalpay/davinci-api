import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, SchemaTypes } from 'mongoose';
import { purifySchema } from 'src/lib/purifySchema';
import { User } from '../user/user.schema';
import {
  AssignmentPriorityEnum,
  AssignmentStatusEnum,
  AssignmentTypeEnum,
} from './assignment.dto';

export class AssignmentSubject {
  @Prop({ type: String, required: false })
  entityType?: string;

  @Prop({ type: SchemaTypes.Mixed, required: false })
  entityId?: string | number;
}

@Schema({ _id: false })
export class Assignment extends Document {
  @Prop({ type: Number })
  _id: number;
  @Prop({ type: String, required: true })
  title: string;

  @Prop({ type: String, required: false })
  description?: string;

  @Prop({ type: String, required: true, enum: AssignmentTypeEnum })
  assignmentType: AssignmentTypeEnum;

  @Prop({ required: true, type: String, ref: User.name })
  assignedBy: string;

  @Prop({ required: true, type: String, ref: User.name })
  assignedTo: string;

  @Prop({ type: AssignmentSubject, required: false })
  subject?: AssignmentSubject;

  @Prop({ type: Date, required: false })
  dueDate?: Date;

  @Prop({
    type: String,
    enum: AssignmentStatusEnum,
    default: AssignmentStatusEnum.DRAFT,
    required: true,
  })
  status: AssignmentStatusEnum;

  @Prop({
    type: String,
    enum: AssignmentPriorityEnum,
    default: AssignmentPriorityEnum.MEDIUM,
    required: true,
  })
  priority: AssignmentPriorityEnum;

  @Prop({ type: SchemaTypes.Mixed, default: {} })
  payload: Record<string, unknown>;

  @Prop({ type: Date, default: Date.now })
  createdAt: Date;

  @Prop({ type: Date, default: Date.now })
  updatedAt: Date;

  @Prop({ type: Date })
  completedAt?: Date;

  @Prop({ type: Date })
  cancelledAt?: Date;

  @Prop({ type: Date })
  learnedAt?: Date;

  @Prop({ type: Date })
  verifiedAt?: Date;

  @Prop({ required: false, type: String, ref: User.name })
  verifiedBy?: string;

  // GM who checks that the assignee really learned the game. Managers and
  // game managers can always verify too.
  @Prop({ required: false, type: String, ref: User.name })
  verifier?: string;

  // Verified automatically as soon as the assignee marks it learned
  // (games nobody in the cafe knows yet).
  @Prop({ required: false, type: Boolean })
  autoVerify?: boolean;

  @Prop({ type: Date })
  fiveDayReminderSentAt?: Date;

  @Prop({ type: Date })
  oneDayReminderSentAt?: Date;

  @Prop({ type: Date })
  managerInformedAt?: Date;
}

export const AssignmentSchema = SchemaFactory.createForClass(Assignment);

purifySchema(AssignmentSchema);
