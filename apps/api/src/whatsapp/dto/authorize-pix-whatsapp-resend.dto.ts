import { Transform } from 'class-transformer';
import { IsBoolean, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

export class AuthorizePixWhatsAppResendDto {
  @IsUUID()
  conversationId!: string;

  @IsBoolean()
  confirmed!: boolean;

  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(10)
  @MaxLength(500)
  justification!: string;
}
