import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('WhatsApp Groups isolation boundary', () => {
  it('does not import individual, client, finance or automation domains', () => {
    const source = readFileSync(join(__dirname, 'whatsapp-groups.service.ts'), 'utf8');
    for (const forbidden of [
      '/clients/',
      '/finance/',
      '/billing/',
      '/recovery/',
      '/referrals/',
      'WhatsAppAutoReply',
      'WhatsAppConversation',
      'MessageDispatch',
      'PaymentIntent',
    ]) {
      expect(source).not.toContain(forbidden);
    }
  });
});
