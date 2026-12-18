import { ServiceUnavailableException } from '@nestjs/common';

export const referralRuntimeModes = ['NORMAL', 'SCHEMA67_CONTINGENCY_READ_ONLY'] as const;

export type ReferralRuntimeMode = (typeof referralRuntimeModes)[number];

export const referralContingencyError = {
  code: 'REFERRAL_CONTINGENCY_READ_ONLY',
  message:
    'Indicacoes estao temporariamente em modo somente leitura durante a contingencia. Tente novamente apos a recuperacao do servico principal.',
} as const;

export function referralRuntimeMode(value: string | undefined): ReferralRuntimeMode {
  return value === 'SCHEMA67_CONTINGENCY_READ_ONLY' ? 'SCHEMA67_CONTINGENCY_READ_ONLY' : 'NORMAL';
}

export function assertReferralWritesAllowed(mode: ReferralRuntimeMode) {
  if (mode === 'SCHEMA67_CONTINGENCY_READ_ONLY') {
    throw new ServiceUnavailableException(referralContingencyError);
  }
}
