import { Transform } from 'class-transformer';
import { IsBoolean, IsEnum, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

export enum WhatsAppGroupRoleFilter {
  ALL = 'ALL',
  ADMINISTERED = 'ADMINISTERED',
  PARTICIPATING = 'PARTICIPATING',
  UNKNOWN = 'UNKNOWN',
}

export class ListWhatsAppGroupsDto {
  @IsUUID()
  connectionId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @IsOptional()
  @IsEnum(WhatsAppGroupRoleFilter)
  role?: WhatsAppGroupRoleFilter = WhatsAppGroupRoleFilter.ALL;

  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  refresh?: boolean;
}

export class WhatsAppGroupDetailDto {
  @IsUUID()
  connectionId!: string;

  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  refresh?: boolean;
}
