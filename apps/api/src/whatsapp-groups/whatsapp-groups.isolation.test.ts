import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('WhatsApp Groups isolation boundary', () => {
  it('does not import individual, client, finance or automation domains', () => {
    const source = [
      'whatsapp-groups.service.ts',
      'whatsapp-group-messages.service.ts',
      'whatsapp-groups-realtime.service.ts',
      'whatsapp-groups-cleanup.service.ts',
      'whatsapp-group-send.service.ts',
      'whatsapp-group-media-cache.service.ts',
      'whatsapp-group-admin.service.ts',
      'whatsapp-group-connection-scope.service.ts',
      'whatsapp-group-scope-events.service.ts',
    ]
      .map((file) => readFileSync(join(__dirname, file), 'utf8'))
      .join('\n');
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
      'WhatsAppInboundMessage',
      'WhatsAppPendingContact',
    ]) {
      expect(source).not.toContain(forbidden);
    }
  });
});
