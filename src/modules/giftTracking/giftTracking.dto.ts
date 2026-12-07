import { ValidationPipe } from '@nestjs/common';
import { PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

const GIFT_SHARE_STATUSES = ['WAITING', 'SHARED', 'NOT_SHARED'];
const GIFT_TYPES = ['GIFT', 'LOAN', 'RAFFLE'];

// Personel sadece kullanıcı adını (simeranya81, @simeranya81, instagram.com/simeranya81) yazabilsin diye profil linkine çevrilir
const toInstagramUrl = (value: unknown) => {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith('https://')) return trimmed;
  const username = trimmed
    .replace(/^(?:https?:\/\/)?(?:www\.)?instagram\.com\//i, '')
    .replace(/^@/, '')
    .replace(/[/?#].*$/, '');
  return /^[\w.]+$/.test(username)
    ? `https://www.instagram.com/${username}`
    : trimmed;
};

export class CreateGiftTagDto {
  @IsString()
  name: string;

  @IsOptional()
  @IsString()
  backgroundColor?: string;
}

export class CreateGiftRecipientDto {
  @IsString()
  name: string;

  @IsOptional()
  @IsArray()
  tags?: number[];

  @IsOptional()
  @IsString()
  contactPerson?: string;

  @IsOptional()
  @IsString()
  phone?: string;

  @IsOptional()
  @IsString()
  address?: string;

  // Panelde link olarak açıldığı için sadece https
  @IsOptional()
  @Transform(({ value }) => toInstagramUrl(value))
  @IsString()
  @Matches(/^$|^https:\/\//, {
    message: 'instagramUrl must start with https://',
  })
  instagramUrl?: string;

  @IsOptional()
  @IsNumber()
  instagramFollowers?: number;

  @IsOptional()
  @IsNumber()
  youtubeFollowers?: number;

  @IsOptional()
  @IsBoolean()
  isBlacklisted?: boolean;
}

export class UpdateGiftRecipientDto extends PartialType(
  CreateGiftRecipientDto,
) {}

export class GiftItemDto {
  @IsString()
  product: string;

  @IsInt()
  @Min(1)
  quantity: number;
}

export class CreateGiftDto {
  @IsInt()
  recipient: number;

  @IsDateString()
  date: string;

  @IsArray()
  @ArrayNotEmpty()
  @ValidateNested({ each: true })
  @Type(() => GiftItemDto)
  items: GiftItemDto[];

  @IsOptional()
  @IsIn(GIFT_TYPES)
  type?: string;

  @ValidateIf((dto) => !!dto.shareStatus)
  @IsIn(GIFT_SHARE_STATUSES)
  shareStatus?: string;

  @IsOptional()
  @IsString()
  engagement?: string;

  @IsOptional()
  @IsString()
  orderReference?: string;

  @IsOptional()
  @IsString()
  note?: string;
}

export class UpdateGiftDto extends PartialType(CreateGiftDto) {}

// Bilinmeyen alanları ve $set gibi güncelleme operatörlerini atar.
export const updateBodyPipe = new ValidationPipe({
  whitelist: true,
  transform: true,
  transformOptions: { enableImplicitConversion: true },
});
