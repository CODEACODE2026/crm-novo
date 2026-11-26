export const WHATSAPP_RECOVERY_CLASSIFICATION_CATEGORIES = [
  'ALREADY_RECOVERED_HEALTHY',
  'CONTINUITY_INCONSISTENT_MANUAL_REVIEW',
  'TERMINAL_PREPARATION_RETRY_BLOCKED',
  'EXISTING_PREPARATION_BLOCKED',
  'CLIENT_MISSING_MANUAL_REVIEW',
  'CLIENT_IDENTITY_MISMATCH_MANUAL_REVIEW',
  'ACTIVE_ATTENDANCE_BLOCKED',
  'HISTORY_CONNECTION_MISMATCH_MANUAL_REVIEW',
  'DUPLICATE_IDENTITY_MANUAL_REVIEW',
  'ACTIVE_OR_RETRYABLE_DISPATCH_BLOCKED',
  'LOCAL_PROVIDER_EVIDENCE_MISSING_MANUAL_REVIEW',
  'REMOTE_IDENTITY_PROOF_REQUIRED',
] as const;

export type WhatsAppRecoveryClassificationCategory =
  (typeof WHATSAPP_RECOVERY_CLASSIFICATION_CATEGORIES)[number];

export type WhatsAppRecoveryContinuityState =
  | 'NONE'
  | 'HEALTHY'
  | 'INCONSISTENT'
  | 'CONCURRENT';

export type WhatsAppRecoveryPreparationState =
  | 'NONE'
  | 'PREPARED'
  | 'ACTIVATED'
  | 'CANCELLED'
  | 'FAILED';

export interface WhatsAppRecoveryContractFacts {
  continuityState: WhatsAppRecoveryContinuityState;
  preparationState: WhatsAppRecoveryPreparationState;
  clientExists: boolean;
  predecessorPhoneE164: string | null;
  clientPhoneE164: string | null;
  predecessorPhoneNormalized: string | null;
  clientPhoneNormalized: string | null;
  hasActiveAttendance: boolean;
  hasHistoryConnectionMismatch: boolean;
  hasDuplicateIdentity: boolean;
  hasActiveOrRetryableDispatch: boolean;
  hasLocalProviderAnchor: boolean;
}

export interface WhatsAppRecoveryClassification {
  category: WhatsAppRecoveryClassificationCategory;
  shortlistIncluded: boolean;
}

const SHORTLIST_CATEGORY: WhatsAppRecoveryClassificationCategory =
  'REMOTE_IDENTITY_PROOF_REQUIRED';

function present(value: string | null): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

export function hasMatchingWhatsAppRecoveryClientIdentity(
  facts: Pick<
    WhatsAppRecoveryContractFacts,
    | 'predecessorPhoneE164'
    | 'clientPhoneE164'
    | 'predecessorPhoneNormalized'
    | 'clientPhoneNormalized'
  >,
): boolean {
  const predecessorE164 = present(facts.predecessorPhoneE164);
  const clientE164 = present(facts.clientPhoneE164);

  if (predecessorE164 && clientE164) {
    return predecessorE164 === clientE164;
  }

  const predecessorNormalized = present(facts.predecessorPhoneNormalized);
  const clientNormalized = present(facts.clientPhoneNormalized);

  return Boolean(
    predecessorNormalized &&
      clientNormalized &&
      predecessorNormalized === clientNormalized,
  );
}

export function classifyWhatsAppRecovery(
  facts: WhatsAppRecoveryContractFacts,
): WhatsAppRecoveryClassification {
  let category: WhatsAppRecoveryClassificationCategory;

  if (facts.continuityState === 'HEALTHY') {
    category = 'ALREADY_RECOVERED_HEALTHY';
  } else if (
    facts.continuityState === 'INCONSISTENT' ||
    facts.continuityState === 'CONCURRENT'
  ) {
    category = 'CONTINUITY_INCONSISTENT_MANUAL_REVIEW';
  } else if (
    facts.preparationState === 'CANCELLED' ||
    facts.preparationState === 'FAILED'
  ) {
    category = 'TERMINAL_PREPARATION_RETRY_BLOCKED';
  } else if (facts.preparationState !== 'NONE') {
    category = 'EXISTING_PREPARATION_BLOCKED';
  } else if (!facts.clientExists) {
    category = 'CLIENT_MISSING_MANUAL_REVIEW';
  } else if (!hasMatchingWhatsAppRecoveryClientIdentity(facts)) {
    category = 'CLIENT_IDENTITY_MISMATCH_MANUAL_REVIEW';
  } else if (facts.hasActiveAttendance) {
    category = 'ACTIVE_ATTENDANCE_BLOCKED';
  } else if (facts.hasHistoryConnectionMismatch) {
    category = 'HISTORY_CONNECTION_MISMATCH_MANUAL_REVIEW';
  } else if (facts.hasDuplicateIdentity) {
    category = 'DUPLICATE_IDENTITY_MANUAL_REVIEW';
  } else if (facts.hasActiveOrRetryableDispatch) {
    category = 'ACTIVE_OR_RETRYABLE_DISPATCH_BLOCKED';
  } else if (!facts.hasLocalProviderAnchor) {
    category = 'LOCAL_PROVIDER_EVIDENCE_MISSING_MANUAL_REVIEW';
  } else {
    category = SHORTLIST_CATEGORY;
  }

  return {
    category,
    shortlistIncluded: category === SHORTLIST_CATEGORY,
  };
}

export function deriveWhatsAppRecoveryShortlist<
  T extends { classification: WhatsAppRecoveryClassification },
>(items: readonly T[]): T[] {
  return items.filter(
    (item) => item.classification.category === SHORTLIST_CATEGORY,
  );
}
