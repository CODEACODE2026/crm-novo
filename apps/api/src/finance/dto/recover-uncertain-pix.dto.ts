import { PaymentProviderCode } from '@prisma/client';
import { IsEnum, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

export class PreviewUncertainPixRecoveryDto {
  @IsEnum(PaymentProviderCode)
  provider!: PaymentProviderCode;

  @IsString()
  @MaxLength(120)
  providerTransactionId!: string;

  @IsOptional()
  @IsUUID()
  credentialId?: string;
}

export class ConfirmUncertainPixRecoveryDto {
  @IsUUID()
  reviewId!: string;

  @IsString()
  @MinLength(10)
  @MaxLength(500)
  justification!: string;
}
