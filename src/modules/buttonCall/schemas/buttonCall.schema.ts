import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';
import { purifySchema } from 'src/lib/purifySchema';
import { Game } from 'src/modules/game/game.schema';
import { Location } from 'src/modules/location/location.schema';
import { User } from 'src/modules/user/user.schema';

@Schema({ _id: false })
export class AssignmentHistoryEntry {
  @Prop({ required: true, type: String, ref: User.name })
  user: string;

  @Prop({ required: true, type: String })
  action: string;

  @Prop({ required: true, type: String })
  hour: string;

  // Why a game master declined (DeclineReasonEnum), with a note for OTHER.
  @Prop({ required: false, type: String })
  reason: string;

  @Prop({ required: false, type: String })
  note: string;

  // The game a "doesn't know the game" decline is about.
  @Prop({ required: false, type: Number })
  game: number;
}

const AssignmentHistoryEntrySchema = SchemaFactory.createForClass(
  AssignmentHistoryEntry,
);

// What happened on the table's screen once nobody was left to explain the
// game: the message was shown, the table closed it (keeps waiting),
// cancelled the call, or changed the request (TableNoticeActionEnum).
@Schema({ _id: false })
export class TableNoticeEntry {
  @Prop({ required: true, type: String })
  action: string;

  @Prop({ required: true, type: String })
  hour: string;

  // CHANGED: what the table asked for instead.
  @Prop({ required: false, type: String })
  gmCallReason: string;

  @Prop({ required: false, type: Number })
  game: number;
}

const TableNoticeEntrySchema = SchemaFactory.createForClass(TableNoticeEntry);

@Schema({ _id: false, timestamps: true })
export class ButtonCall extends Document {
  @Prop({ type: Number })
  _id: number;

  @Prop({ required: true, type: String })
  tableName: string;

  @Prop({ required: true, type: Number, ref: Location.name })
  location: number;

  @Prop({ required: true, type: String })
  date: string;

  @Prop({ required: true, type: String })
  startHour: string;

  @Prop({ required: false, type: String })
  finishHour: string;

  @Prop({ required: false, type: String, default: 'TABLECALL' })
  type: string;

  @Prop({ required: true, type: Number, default: 1 })
  callCount: number;

  @Prop({ required: false, type: String })
  duration: string;

  @Prop({ required: false, type: String, ref: User.name })
  createdBy: string;

  @Prop({ required: false, type: String, ref: User.name })
  cancelledBy: string;

  @Prop({ required: false, type: String })
  gmCallReason: string;

  @Prop({ required: false, type: Number, ref: Game.name })
  game: number;

  @Prop({ required: false, type: String, ref: User.name })
  assignedTo: string;

  @Prop({ required: false, type: String })
  assignedHour: string;

  @Prop({ type: [String], default: [] })
  declinedBy: string[];

  // An explanation call that everyone who knows the game declined; the
  // table is offered to pick another game.
  @Prop({ required: false, type: Boolean })
  explainerUnavailable: boolean;

  @Prop({ type: [AssignmentHistoryEntrySchema], default: [] })
  assignmentHistory: AssignmentHistoryEntry[];

  @Prop({ type: [TableNoticeEntrySchema], default: undefined })
  tableNotices: TableNoticeEntry[];

  // The bar's order ready call: the ready orders it was raised for, and
  // whether they go upstairs. A call without orders (nothing was marked
  // ready yet) is answered once nothing ready is left.
  @Prop({ type: [Number], default: undefined })
  orders: number[];

  @Prop({ required: false, type: Boolean })
  upstairs: boolean;
}

export const ButtonCallSchema = SchemaFactory.createForClass(ButtonCall);

// Indexes for frequent queries - optimized
// For create() and close() - finding active button calls (covers both queries)
ButtonCallSchema.index({
  tableName: 1,
  location: 1,
  date: 1,
  finishHour: 1,
  type: 1,
});
// For averageButtonCallStats() - date and location queries with finishHour
ButtonCallSchema.index({ date: 1, location: 1, finishHour: 1 });
// For findButtonCallsQuery() - location and createdAt sorting (also covers location-only queries)
ButtonCallSchema.index({ location: 1, createdAt: -1 });
// For getTodayQueuePositionsByType() - active calls with date range and type sorting
ButtonCallSchema.index({
  finishHour: 1,
  date: 1,
  location: 1,
  type: 1,
  createdAt: 1,
});

// For the assignment cron and last-activity lookups.
ButtonCallSchema.index({ date: 1, location: 1, type: 1, assignedTo: 1 });

purifySchema(ButtonCallSchema);
