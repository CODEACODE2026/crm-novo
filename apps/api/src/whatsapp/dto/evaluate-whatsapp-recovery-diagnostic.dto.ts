import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsUUID,
} from 'class-validator';

export const WHATSAPP_RECOVERY_DIAGNOSTIC_COMPARISON_MODES = [
  'CANONICAL_ONLY',
] as const;

export type WhatsAppRecoveryDiagnosticComparisonMode =
  (typeof WHATSAPP_RECOVERY_DIAGNOSTIC_COMPARISON_MODES)[number];

export class EvaluateWhatsAppRecoveryDiagnosticDto {
  @IsUUID('4')
  targetConnectionId!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(25)
  @ArrayUnique()
  @IsUUID('4', { each: true })
  predecessorConversationIds!: string[];

  @IsIn(WHATSAPP_RECOVERY_DIAGNOSTIC_COMPARISON_MODES)
  comparisonMode!: WhatsAppRecoveryDiagnosticComparisonMode;
}
