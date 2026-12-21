import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : value;

export class RequestLoginCodeDto {
  @IsString()
  @MaxLength(30)
  phone: string;
}

export class VerifyLoginCodeDto extends RequestLoginCodeDto {
  @Matches(/^\d{6}$/, { message: 'Kod 6 haneli olmalı.' })
  code: string;
}

export class UpdateCustomerAccountDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'Adını yaz.' })
  @MaxLength(50)
  name: string;

  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'Soyadını yaz.' })
  @MaxLength(50)
  surname: string;
}

export class CompleteLoginDto extends UpdateCustomerAccountDto {
  @IsString()
  @MaxLength(30)
  phone: string;

  @IsString()
  @MaxLength(100)
  ticket: string;

  // Numaranın eski sahibinin hesabı yerine yeni hesap açar.
  @IsOptional()
  @IsBoolean()
  startFresh?: boolean;
}
