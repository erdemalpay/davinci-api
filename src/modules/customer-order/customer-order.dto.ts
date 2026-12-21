import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : value;

export class TableCodeDto {
  @IsString()
  @MaxLength(300)
  code: string;
}

export class CustomerOrderLineDto {
  @IsInt()
  item: number;

  @IsInt()
  @Min(1)
  @Max(10, { message: 'Bir üründen en fazla 10 adet sipariş edebilirsin.' })
  quantity: number;

  // Müşterinin ekranda gördüğü birim fiyat.
  @IsNumber()
  price: number;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(150, { message: 'Not en fazla 150 karakter olabilir.' })
  note?: string;
}

export class CreateCustomerOrderDto extends TableCodeDto {
  // Aynı sipariş yeniden gönderilirse ikinci kez oluşmaz.
  @IsUUID()
  requestId: string;

  // Karekod okutulduğunda açık olan masa kaydı.
  @IsInt()
  table: number;

  @IsOptional()
  @Transform(trim)
  @Matches(/^\d{1,3}$/, { message: 'Oyuncu numaranı rakamla yaz.' })
  player?: string;

  @IsArray()
  @ArrayNotEmpty({ message: 'Sepetin boş.' })
  @ArrayMaxSize(20, { message: 'Tek siparişte en fazla 20 çeşit olabilir.' })
  @ValidateNested({ each: true })
  @Type(() => CustomerOrderLineDto)
  lines: CustomerOrderLineDto[];
}
