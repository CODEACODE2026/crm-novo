import { Type } from 'class-transformer';
import {
  Equals,
  IsEnum,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { ManualChargePayerType } from './create-manual-charge.dto';

export class BeginManualChargeConversationAttemptDto {
  @IsUUID()
  conversationId!: string;
}

export class CreateConversationManualChargeDto {
  @IsString()
  @MinLength(3)
  description!: string;

  @IsUUID()
  categoryId!: string;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  amount!: number;

  @IsString()
  dueDate!: string;

  @IsEnum(ManualChargePayerType)
  payerType!: ManualChargePayerType;

  @IsOptional()
  @IsUUID()
  clientId?: string;

  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(160)
  payerName?: string;

  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(32)
  payerPhone?: string;
}

export class AuthorizeNextManualChargeAttemptDto {
  @Equals(true)
  confirmed!: true;

  @IsString()
  @MinLength(8)
  @MaxLength(500)
  justification!: string;
}

export class DiscardManualChargeAttemptDto {
  @Equals(true)
  confirmed!: true;

  @IsString()
  @MinLength(8)
  @MaxLength(500)
  justification!: string;
}

export class AuthorizeIdenticalManualChargeAttemptDto {
  @Equals(true)
  confirmed!: true;

  @IsString()
  @MinLength(8)
  @MaxLength(500)
  justification!: string;
}
