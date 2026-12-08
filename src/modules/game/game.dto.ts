import { ApiProperty } from '@nestjs/swagger';
import {
  IsBoolean,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
} from 'class-validator';

export class GameDto {
  @IsNumber()
  _id: number;

  @IsString()
  @ApiProperty()
  name: string;

  @IsString()
  image: string;

  @IsString()
  thumbnail: string;

  @IsBoolean()
  @ApiProperty()
  expansion: boolean;

  @IsOptional()
  @IsNumber()
  narrationDurationPoint?: number;
}

// BGG'de kaydı olmayan oyunlar; _id'yi servis verir
export class ManualGameDto {
  @IsString()
  @IsNotEmpty()
  @ApiProperty()
  name: string;

  // Görsel herkese açık sayfalarda (Oyun Var mı) gösterildiği için sadece https
  @IsOptional()
  @IsString()
  @Matches(/^$|^https:\/\//, { message: 'image must start with https://' })
  image?: string;

  @IsOptional()
  @IsBoolean()
  expansion?: boolean;
}
