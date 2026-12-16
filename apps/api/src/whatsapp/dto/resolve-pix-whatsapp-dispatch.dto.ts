import { Transform } from 'class-transformer';
import { IsEnum, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

export enum PixWhatsAppUncertainResolution {
  CONFIRMED_SENT = 'CONFIRMED_SENT',
  CONFIRMED_NOT_SENT = 'CONFIRMED_NOT_SENT',
  STILL_UNKNOWN = 'STILL_UNKNOWN',
}

export class ResolvePixWhatsAppDispatchDto {
  @IsUUID()
  conversationId!: string;

  @IsEnum(PixWhatsAppUncertainResolution)
  resolution!: PixWhatsAppUncertainResolution;

  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(10)
  @MaxLength(500)
  justification!: string;
}
