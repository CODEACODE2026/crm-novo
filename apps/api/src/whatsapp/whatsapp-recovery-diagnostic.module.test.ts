import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = __dirname;
const moduleSource = readFileSync(
  join(root, 'whatsapp-recovery-diagnostic.module.ts'),
  'utf8',
);
const controllerSource = readFileSync(
  join(root, 'whatsapp-recovery-diagnostic.controller.ts'),
  'utf8',
);

describe('WhatsApp recovery diagnostic module isolation', () => {
  it('contains no mutable WhatsApp, provider, Billing or Recovery dependency', () => {
    expect(moduleSource).not.toMatch(
      /WhatsAppService|WHATSAPP_PROVIDER|Kirago|Billing|RecoveryService/,
    );
    expect(controllerSource).not.toMatch(
      /WhatsAppService|WHATSAPP_PROVIDER|Kirago|Billing|RecoveryService/,
    );
  });

  it('exposes no prepare, apply, link or send route', () => {
    expect(controllerSource).not.toMatch(
      /@(Post|Put|Patch|Delete)\(['"](?:prepare|apply|link|send)/,
    );
    expect(controllerSource).toContain("@Post('evaluate')");
  });
});
