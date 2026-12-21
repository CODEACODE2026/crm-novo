import { Transform } from 'class-transformer';
import { IsBoolean, IsEnum, IsInt, IsOptional, IsString, IsUUID, Max, Min } from 'class-validator';
import { WhatsAppGroupRetentionPolicy } from '@prisma/client';

export class ListWhatsAppGroupMessagesDto {
  @IsUUID() connectionId!: string;
  @IsOptional() @IsString() cursor?: string;
  @IsOptional() @Transform(({ value }) => Number(value)) @IsInt() @Min(1) @Max(100) limit = 50;
}

export class UpdateWhatsAppGroupRetentionDto {
  @IsUUID() connectionId!: string;
  @IsEnum(WhatsAppGroupRetentionPolicy) policy!: WhatsAppGroupRetentionPolicy;
  @IsOptional() @IsInt() @Min(1000) @Max(1_000_000) fullHistoryQuotaMessages?: number;
  @IsOptional() @IsBoolean() mediaRetentionEnabled?: boolean;
}

export class MarkWhatsAppGroupReadDto {
  @IsUUID() connectionId!: string;
  @IsOptional() @IsUUID() messageId?: string;
}
