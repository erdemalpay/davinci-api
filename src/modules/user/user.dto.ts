import { ApiProperty } from '@nestjs/swagger';
import {
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsNumber,
  IsOptional,
  IsString,
} from 'class-validator';
import { RolePermissionEnum } from './user.enums';
import { Role } from './user.role.schema';
import { UserSettings } from './user.schema';

export class CreateUserDto {
  @IsString()
  @ApiProperty()
  name: string;

  @IsOptional()
  @IsString()
  _id: string;

  @IsString()
  fullName: string;

  @IsOptional()
  @IsString()
  password: string;

  @IsOptional()
  @IsBoolean()
  active: boolean;

  @IsString()
  imageUrl: string;

  @IsOptional()
  @IsString()
  cafeId?: string;
}

export class CreateRoleDto {
  @IsString()
  @ApiProperty()
  name: string;

  @IsString()
  @ApiProperty()
  color: string;

  @IsArray()
  @IsEnum(RolePermissionEnum, { each: true })
  @ApiProperty({
    enum: RolePermissionEnum,
    isArray: true,
    example: [RolePermissionEnum.MANAGEMENT, RolePermissionEnum.OPERATION],
  })
  permissions: RolePermissionEnum[];
}

export class UpdateRoleDto {
  @IsOptional()
  @IsString()
  @ApiProperty({ required: false })
  name?: string;

  @IsOptional()
  @IsString()
  @ApiProperty({ required: false })
  color?: string;

  @IsOptional()
  @IsArray()
  @IsEnum(RolePermissionEnum, { each: true })
  @ApiProperty({
    enum: RolePermissionEnum,
    isArray: true,
    required: false,
    example: [RolePermissionEnum.MANAGEMENT, RolePermissionEnum.OPERATION],
  })
  permissions?: RolePermissionEnum[];
}

export class CompleteGameLearningTaskDto {
  @IsNumber()
  @ApiProperty()
  assignmentId: number;

  @IsOptional()
  @IsString()
  @ApiProperty({ required: false })
  learnDate?: string;

  @IsOptional()
  @IsBoolean()
  @ApiProperty({ required: false, default: true })
  isLearned?: boolean;
}

export class VerifyGameLearningTaskDto {
  @IsNumber()
  @ApiProperty()
  assignmentId: number;

  @IsOptional()
  @IsBoolean()
  @ApiProperty({ required: false, default: true })
  isVerified?: boolean;
}

export class UpdateFavoritePagesDto {
  @IsArray()
  @ArrayUnique()
  @IsString({ each: true })
  @ApiProperty({ type: [String], example: ['/menu', '/orders'] })
  favoritePages: string[];
}

export class UserResponse {
  @ApiProperty()
  name: string;

  @ApiProperty()
  active: boolean;

  @ApiProperty()
  role: Role;

  @ApiProperty()
  _id: number;

  @ApiProperty()
  imageUrl: string;

  @ApiProperty()
  phone: string;

  @ApiProperty()
  address: string;

  @ApiProperty()
  settings: UserSettings;
}

export enum RoleEnum {
  MANAGER = 1,
  GAMEMASTER,
  GAMEMANAGER,
  OPERATIONSASISTANT,
  BARISTA,
  KITCHEN,
  SERVICE,
  CLEANING,
  KITCHEN2,
  KITCHEN3,
  BARCHEF,
  COUNTER,
  PUBLICRELATION,
}

// Roles that take game master calls only on a day they opted in
// (settings.includeInGameAssignmentsDate).
export const OPT_IN_GAME_CALL_ROLES = [
  RoleEnum.MANAGER,
  RoleEnum.PUBLICRELATION,
];
