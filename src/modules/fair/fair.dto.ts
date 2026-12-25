import { Transform, Type } from 'class-transformer';
import {
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsPositive,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';

export class CreateFairDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  name: string;
}

export class UpdateFairDto extends CreateFairDto {}

export class FairItemDto {
  @IsInt()
  item: number;

  @IsNumber()
  @Min(0)
  price: number;

  @IsInt()
  @IsPositive()
  quantity: number;
}

export class AddFairItemsDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique((row: FairItemDto) => row.item)
  @ValidateNested({ each: true })
  @Type(() => FairItemDto)
  items: FairItemDto[];
}
