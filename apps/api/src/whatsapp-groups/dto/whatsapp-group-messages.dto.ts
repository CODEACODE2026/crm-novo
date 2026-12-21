import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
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

export const whatsAppGroupSendTypes = [
  'TEXT',
  'IMAGE',
  'AUDIO',
  'VIDEO',
  'DOCUMENT',
  'STICKER',
] as const;
export type WhatsAppGroupSendType = (typeof whatsAppGroupSendTypes)[number];

export class SendWhatsAppGroupMessageDto {
  @IsUUID() connectionId!: string;
  @IsUUID() requestId!: string;
  @IsIn(whatsAppGroupSendTypes) type!: WhatsAppGroupSendType;
  @IsOptional() @IsString() @MaxLength(65_536) text?: string;
  @IsOptional() @IsString() mediaDataUrl?: string;
  @IsOptional() @IsString() @MaxLength(255) mimeType?: string;
  @IsOptional() @IsString() @MaxLength(255) fileName?: string;
  @IsOptional() @IsBoolean() ptt?: boolean;
  @IsOptional() @IsInt() @Min(0) @Max(86_400) durationSeconds?: number;
  @IsOptional() @IsUUID() replyToMessageId?: string;
}

export class WhatsAppGroupMediaQueryDto {
  @IsUUID() connectionId!: string;
}
