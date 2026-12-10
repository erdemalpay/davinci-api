import { IsNotEmpty, IsNumber, IsOptional, IsString } from 'class-validator';

export enum VisitSource {
  PANEL = 'panel',
  FACE_RECOGNITION = 'face_recognition',
  QR = 'qr',
  AUTO = 'auto',
}
export class VisitDto {
  _id?: number;
  location?: number;
  date?: string;
  startHour?: string;
  finishHour?: string;
  user?: string;
  visitStartSource?: VisitSource;
  visitFinishSource?: VisitSource;
  status?: string;
}
export class CafeVisitDto {
  location: number;
  type: VisitTypes;
  userData: string;
  date: string;
  hour: string;
  status?: string;
}
export class CafeActivityDto {
  date: string;
  location: number;
  hour: string;
  personCount: number;
  groupName: string;
  price?: number;
  complimentary?: string;
  contact: string;
  isCompleted?: boolean;
  isCancelled?: boolean;
  cancelNote?: string;
}

export enum VisitTypes {
  ENTRY = 'entry',
  EXIT = 'exit',
}
export enum VisitStatus {
  WRONG_ENTRY = 'wrong_entry',
}

export class QrCheckInDto {
  @IsString()
  @IsNotEmpty()
  code: string;
}

export class ManagerCheckInDto {
  @IsNumber()
  @IsNotEmpty()
  location: number;

  // Managers only: check someone else in or out. Defaults to the requester.
  @IsOptional()
  @IsString()
  user?: string;
}
