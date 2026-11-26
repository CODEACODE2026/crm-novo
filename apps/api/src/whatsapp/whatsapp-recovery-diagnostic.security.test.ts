import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const sourceRoot = join(__dirname);
const serviceSource = readFileSync(
  join(sourceRoot, 'whatsapp-recovery-diagnostic.service.ts'),
  'utf8',
);
const coordinationSource = readFileSync(
  join(sourceRoot, 'whatsapp-recovery-diagnostic-coordination.service.ts'),
  'utf8',
);
const dtoSource = readFileSync(
  join(sourceRoot, 'dto/evaluate-whatsapp-recovery-diagnostic.dto.ts'),
  'utf8',
);
const moduleSource = readFileSync(join(sourceRoot, 'whatsapp.module.ts'), 'utf8');

describe('WhatsApp recovery diagnostic static isolation', () => {
  it('does not import runtime, provider, Kirago, Billing or Recovery dependencies', () => {
    expect(serviceSource).not.toMatch(
      /WhatsAppService|WHATSAPP_PROVIDER|kirago|BillingService|RecoveryService/,
    );
  });

  it('contains no Prisma writes or provider operations', () => {
    expect(serviceSource).not.toMatch(/PrismaService|@prisma\/client/);
    expect(serviceSource).not.toMatch(
      /\b(?:prisma|tx)\.\w+\.(?:create|createMany|update|updateMany|upsert|delete|deleteMany)\s*\(/,
    );
    expect(serviceSource).not.toMatch(
      /sendMessage|sendText|connect\(|disconnect\(|webhook|presence/i,
    );
  });

  it('does not define apply or mutable command fields in the DTO', () => {
    expect(dtoSource).not.toMatch(/\bapply\b|\bsend\b|\bprepare\b|\blink\b/);
  });

  it('is not registered in the WhatsApp module', () => {
    expect(moduleSource).not.toContain('WhatsAppRecoveryDiagnosticService');
    expect(moduleSource).not.toContain('WhatsAppRecoveryDiagnosticController');
  });

  it('uses distinct versioned domains for case references, throttle identity and locks', () => {
    expect(serviceSource).toContain('whatsapp-recovery-diagnostic:v1:');
    expect(coordinationSource).toContain(
      'whatsapp-recovery-diagnostic:rate:v1:',
    );
    expect(coordinationSource).toContain(
      'whatsapp-recovery-diagnostic:admin-lock:v1:',
    );
    expect(coordinationSource).toContain(
      'whatsapp-recovery-diagnostic:global-lock:v1:',
    );
  });
});
