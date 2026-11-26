import { describe, expect, it } from 'vitest';
import {
  WHATSAPP_RECOVERY_CLASSIFICATION_CATEGORIES,
  classifyWhatsAppRecovery,
  deriveWhatsAppRecoveryShortlist,
  hasMatchingWhatsAppRecoveryClientIdentity,
  type WhatsAppRecoveryContractFacts,
} from './whatsapp-recovery-contract';

function eligibleFacts(
  overrides: Partial<WhatsAppRecoveryContractFacts> = {},
): WhatsAppRecoveryContractFacts {
  return {
    continuityState: 'NONE',
    preparationState: 'NONE',
    clientExists: true,
    predecessorPhoneE164: '+5544999999999',
    clientPhoneE164: '+5544999999999',
    predecessorPhoneNormalized: '5544999999999',
    clientPhoneNormalized: '5544999999999',
    hasActiveAttendance: false,
    hasHistoryConnectionMismatch: false,
    hasDuplicateIdentity: false,
    hasActiveOrRetryableDispatch: false,
    hasLocalProviderAnchor: true,
    ...overrides,
  };
}

describe('WhatsApp recovery contract', () => {
  describe('client identity', () => {
    it('requires exact E.164 equality when both sides have E.164', () => {
      expect(hasMatchingWhatsAppRecoveryClientIdentity(eligibleFacts())).toBe(
        true,
      );

      expect(
        hasMatchingWhatsAppRecoveryClientIdentity(
          eligibleFacts({ clientPhoneE164: '+5544888888888' }),
        ),
      ).toBe(false);
    });

    it('uses matching normalized phones when either E.164 is absent', () => {
      expect(
        hasMatchingWhatsAppRecoveryClientIdentity(
          eligibleFacts({ clientPhoneE164: null }),
        ),
      ).toBe(true);

      expect(
        hasMatchingWhatsAppRecoveryClientIdentity(
          eligibleFacts({
            predecessorPhoneE164: null,
            clientPhoneNormalized: '5544888888888',
          }),
        ),
      ).toBe(false);
    });

    it('fails closed when fallback normalized evidence is missing', () => {
      expect(
        hasMatchingWhatsAppRecoveryClientIdentity(
          eligibleFacts({
            predecessorPhoneE164: null,
            predecessorPhoneNormalized: null,
          }),
        ),
      ).toBe(false);

      expect(
        hasMatchingWhatsAppRecoveryClientIdentity(
          eligibleFacts({
            clientPhoneE164: null,
            clientPhoneNormalized: '   ',
          }),
        ),
      ).toBe(false);
    });
  });

  describe('fixed precedence and mutually exclusive categories', () => {
    const cases: Array<{
      name: string;
      facts: Partial<WhatsAppRecoveryContractFacts>;
      category: ReturnType<typeof classifyWhatsAppRecovery>['category'];
    }> = [
      {
        name: 'healthy continuity',
        facts: {
          continuityState: 'HEALTHY',
          preparationState: 'FAILED',
          clientExists: false,
          hasActiveOrRetryableDispatch: true,
        },
        category: 'ALREADY_RECOVERED_HEALTHY',
      },
      {
        name: 'inconsistent continuity',
        facts: { continuityState: 'INCONSISTENT' },
        category: 'CONTINUITY_INCONSISTENT_MANUAL_REVIEW',
      },
      {
        name: 'concurrent continuity',
        facts: { continuityState: 'CONCURRENT' },
        category: 'CONTINUITY_INCONSISTENT_MANUAL_REVIEW',
      },
      {
        name: 'cancelled preparation tombstone',
        facts: { preparationState: 'CANCELLED' },
        category: 'TERMINAL_PREPARATION_RETRY_BLOCKED',
      },
      {
        name: 'failed preparation tombstone',
        facts: { preparationState: 'FAILED' },
        category: 'TERMINAL_PREPARATION_RETRY_BLOCKED',
      },
      {
        name: 'prepared preparation',
        facts: { preparationState: 'PREPARED' },
        category: 'EXISTING_PREPARATION_BLOCKED',
      },
      {
        name: 'activated preparation',
        facts: { preparationState: 'ACTIVATED' },
        category: 'EXISTING_PREPARATION_BLOCKED',
      },
      {
        name: 'missing client',
        facts: { clientExists: false },
        category: 'CLIENT_MISSING_MANUAL_REVIEW',
      },
      {
        name: 'identity mismatch',
        facts: { clientPhoneE164: '+5544888888888' },
        category: 'CLIENT_IDENTITY_MISMATCH_MANUAL_REVIEW',
      },
      {
        name: 'active attendance',
        facts: { hasActiveAttendance: true },
        category: 'ACTIVE_ATTENDANCE_BLOCKED',
      },
      {
        name: 'history connection mismatch',
        facts: { hasHistoryConnectionMismatch: true },
        category: 'HISTORY_CONNECTION_MISMATCH_MANUAL_REVIEW',
      },
      {
        name: 'duplicate identity',
        facts: { hasDuplicateIdentity: true },
        category: 'DUPLICATE_IDENTITY_MANUAL_REVIEW',
      },
      {
        name: 'active or retryable dispatch',
        facts: { hasActiveOrRetryableDispatch: true },
        category: 'ACTIVE_OR_RETRYABLE_DISPATCH_BLOCKED',
      },
      {
        name: 'missing local provider anchor',
        facts: { hasLocalProviderAnchor: false },
        category: 'LOCAL_PROVIDER_EVIDENCE_MISSING_MANUAL_REVIEW',
      },
      {
        name: 'all local gates passed',
        facts: {},
        category: 'REMOTE_IDENTITY_PROOF_REQUIRED',
      },
    ];

    for (const testCase of cases) {
      it(`classifies ${testCase.name}`, () => {
        const result = classifyWhatsAppRecovery(
          eligibleFacts(testCase.facts),
        );

        expect(result.category).toBe(testCase.category);
        expect(result.shortlistIncluded).toBe(
          testCase.category === 'REMOTE_IDENTITY_PROOF_REQUIRED',
        );
      });
    }

    it('declares no eligible-to-apply category', () => {
      expect(
        new Set(WHATSAPP_RECOVERY_CLASSIFICATION_CATEGORIES).size,
      ).toBe(WHATSAPP_RECOVERY_CLASSIFICATION_CATEGORIES.length);
      expect(WHATSAPP_RECOVERY_CLASSIFICATION_CATEGORIES).not.toContain(
        'ELIGIBLE_TO_APPLY',
      );
    });

    it('emits only the highest-priority category when blockers overlap', () => {
      const overlappingFacts = eligibleFacts({
        continuityState: 'INCONSISTENT',
        preparationState: 'FAILED',
        clientExists: false,
        clientPhoneE164: '+5544888888888',
        hasActiveAttendance: true,
        hasHistoryConnectionMismatch: true,
        hasDuplicateIdentity: true,
        hasActiveOrRetryableDispatch: true,
        hasLocalProviderAnchor: false,
      });

      expect(classifyWhatsAppRecovery(overlappingFacts)).toEqual({
        category: 'CONTINUITY_INCONSISTENT_MANUAL_REVIEW',
        shortlistIncluded: false,
      });
      expect(
        classifyWhatsAppRecovery({
          ...overlappingFacts,
          continuityState: 'NONE',
        }).category,
      ).toBe('TERMINAL_PREPARATION_RETRY_BLOCKED');
      expect(
        classifyWhatsAppRecovery({
          ...overlappingFacts,
          continuityState: 'NONE',
          preparationState: 'NONE',
        }).category,
      ).toBe('CLIENT_MISSING_MANUAL_REVIEW');
      expect(
        classifyWhatsAppRecovery({
          ...overlappingFacts,
          continuityState: 'NONE',
          preparationState: 'NONE',
          clientExists: true,
        }).category,
      ).toBe('CLIENT_IDENTITY_MISMATCH_MANUAL_REVIEW');
      expect(
        classifyWhatsAppRecovery({
          ...overlappingFacts,
          continuityState: 'NONE',
          preparationState: 'NONE',
          clientExists: true,
          clientPhoneE164: overlappingFacts.predecessorPhoneE164,
        }).category,
      ).toBe('ACTIVE_ATTENDANCE_BLOCKED');
      expect(
        classifyWhatsAppRecovery({
          ...overlappingFacts,
          continuityState: 'NONE',
          preparationState: 'NONE',
          clientExists: true,
          clientPhoneE164: overlappingFacts.predecessorPhoneE164,
          hasActiveAttendance: false,
        }).category,
      ).toBe('HISTORY_CONNECTION_MISMATCH_MANUAL_REVIEW');
      expect(
        classifyWhatsAppRecovery({
          ...overlappingFacts,
          continuityState: 'NONE',
          preparationState: 'NONE',
          clientExists: true,
          clientPhoneE164: overlappingFacts.predecessorPhoneE164,
          hasActiveAttendance: false,
          hasHistoryConnectionMismatch: false,
        }).category,
      ).toBe('DUPLICATE_IDENTITY_MANUAL_REVIEW');
      expect(
        classifyWhatsAppRecovery({
          ...overlappingFacts,
          continuityState: 'NONE',
          preparationState: 'NONE',
          clientExists: true,
          clientPhoneE164: overlappingFacts.predecessorPhoneE164,
          hasActiveAttendance: false,
          hasHistoryConnectionMismatch: false,
          hasDuplicateIdentity: false,
        }).category,
      ).toBe('ACTIVE_OR_RETRYABLE_DISPATCH_BLOCKED');
      expect(
        classifyWhatsAppRecovery({
          ...overlappingFacts,
          continuityState: 'NONE',
          preparationState: 'NONE',
          clientExists: true,
          clientPhoneE164: overlappingFacts.predecessorPhoneE164,
          hasActiveAttendance: false,
          hasHistoryConnectionMismatch: false,
          hasDuplicateIdentity: false,
          hasActiveOrRetryableDispatch: false,
        }).category,
      ).toBe('LOCAL_PROVIDER_EVIDENCE_MISSING_MANUAL_REVIEW');
    });
  });

  it('derives the shortlist only from canonical classifications', () => {
    const items = [
      {
        caseRef: 'identity-conflict',
        classification: classifyWhatsAppRecovery(
          eligibleFacts({ clientPhoneE164: '+5544888888888' }),
        ),
      },
      {
        caseRef: 'dispatch-blocked',
        classification: classifyWhatsAppRecovery(
          eligibleFacts({ hasActiveOrRetryableDispatch: true }),
        ),
      },
      {
        caseRef: 'provider-proof-required',
        classification: classifyWhatsAppRecovery(eligibleFacts()),
      },
      {
        caseRef: 'provider-anchor-missing',
        classification: classifyWhatsAppRecovery(
          eligibleFacts({ hasLocalProviderAnchor: false }),
        ),
      },
    ];

    expect(
      deriveWhatsAppRecoveryShortlist(items).map((item) => item.caseRef),
    ).toEqual(['provider-proof-required']);
  });
});
