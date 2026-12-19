import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { assertReferralWritesAllowed, referralRuntimeMode } from './referral-runtime-mode';

const candidateEntrypoint = readFileSync(
  join(process.cwd(), 'src/main-referral-candidate.ts'),
  'utf8',
);
const contingencyEntrypoint = readFileSync(
  join(process.cwd(), 'src/main-referral-contingency.ts'),
  'utf8',
);
const runbook = readFileSync(
  join(process.cwd(), '../../docs/project/REFERRAL-MANAGEMENT1-ROLLBACK.md'),
  'utf8',
);
const packager = readFileSync(
  join(process.cwd(), '../../scripts/release/prepare-referral-management1-runtimes.sh'),
  'utf8',
);

describe('referral schema-67 contingency runtime', () => {
  it('uses separate entrypoints that force immutable runtime profiles', () => {
    expect(candidateEntrypoint).toContain("REFERRAL_RUNTIME_MODE = 'NORMAL'");
    expect(contingencyEntrypoint).toContain(
      "REFERRAL_RUNTIME_MODE = 'SCHEMA67_CONTINGENCY_READ_ONLY'",
    );
    expect(candidateEntrypoint).toContain("import('./main')");
    expect(contingencyEntrypoint).toContain("import('./main')");
  });

  it('fails referral writes closed only in contingency mode', () => {
    expect(referralRuntimeMode(undefined)).toBe('NORMAL');
    expect(referralRuntimeMode('NORMAL')).toBe('NORMAL');
    expect(() => assertReferralWritesAllowed('NORMAL')).not.toThrow();
    expect(() => assertReferralWritesAllowed('SCHEMA67_CONTINGENCY_READ_ONLY')).toThrow(
      'Indicacoes estao temporariamente em modo somente leitura',
    );
  });

  it('packages independently identifiable candidate and contingency runtimes', () => {
    expect(packager).toContain('create_profile candidate dist/src/main-referral-candidate.js');
    expect(packager).toContain('create_profile contingency dist/src/main-referral-contingency.js');
    expect(packager).toContain('LEGACY_61977F9_ALLOWED=false');
    expect(packager).toContain('RELEASE-CONTENTS-SHA256SUMS');
    expect(packager).toContain("! -name 'RELEASE-CONTENTS-SHA256SUMS'");
    expect(packager).toContain('SHA256SUMS');
    expect(packager.lastIndexOf('chmod 0755 "$target/START.sh"')).toBeGreaterThan(
      packager.indexOf('find "$target" -type f'),
    );
    expect(packager).toContain('chmod 0755 "$target"/prisma-engines/schema-engine-*');
    expect(packager).toContain('PRISMA_SCHEMA_ENGINE_BINARY');
    expect(packager).toContain('PRISMA_QUERY_ENGINE_LIBRARY');
    expect(packager).toContain('dist/src/operations/inspect-referral-schema67.js');
    expect(packager).toContain('dist/src/operations/replay-referral-contingency-events.js');
    expect(packager).toContain('OPERATIONAL_CLIS=COMPILED_NODE_NO_PACKAGE_MANAGER');
  });

  it('prohibits legacy rollback after migration 67 without a conditional preflight', () => {
    expect(runbook).toContain('fica proibido');
    expect(runbook).toContain('O preflight `referrals:rollback-preflight` é somente diagnóstico');
    expect(runbook).toContain('Não prossiga sem os dois runtimes extraídos e validados.');
    expect(runbook).toContain('A API permanece parada entre os passos 4 e 7.');
    expect(runbook).toContain('nunca para `61977f9`');
    expect(runbook).toContain('COMMIT incerto');
    expect(runbook).toContain('INCOMPATIBLE_OR_PARTIAL');
    expect(runbook).toContain('CONTINGENCY → REPLAYING → NORMAL');
    expect(runbook).toContain('node dist/src/operations/inspect-referral-schema67.js');
    expect(runbook).toContain(
      'node dist/src/operations/replay-referral-contingency-events.js --limit 100',
    );
    expect(runbook).not.toContain('pnpm referrals:inspect-schema67');
    expect(runbook).not.toContain('pnpm referrals:replay-contingency');
  });
});
