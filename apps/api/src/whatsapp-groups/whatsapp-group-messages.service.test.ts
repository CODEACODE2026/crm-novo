import { describe, expect, it, vi } from 'vitest';
import type { NormalizedWhatsAppMessage } from '../whatsapp/kirago/kirago-webhook-normalizer';
import { WhatsAppGroupMessagesService } from './whatsapp-group-messages.service';

const message = (
  overrides: Partial<NormalizedWhatsAppMessage> = {},
): NormalizedWhatsAppMessage => ({
  kind: 'MESSAGE',
  provider: 'KIRAGO',
  instanceName: 'principal',
  providerUserId: null,
  phone: null,
  contactName: 'Ana',
  messageId: 'provider-1',
  direction: 'INCOMING',
  messageType: 'text',
  text: 'mensagem de grupo',
  messageTimestamp: new Date('2026-12-21T12:00:00Z'),
  receivedAt: new Date('2026-12-21T12:00:01Z'),
  isGroup: true,
  groupJid: '120363000001@g.us',
  participantJid: '5544999999999@s.whatsapp.net',
  ephemeralExpirationSeconds: null,
  mediaMetadata: null,
  mediaDownloadMetadata: null,
  replyContext: null,
  providerJids: null,
  contacts: null,
  ...overrides,
});

describe('WhatsAppGroupMessagesService', () => {
  it('keeps REALTIME_ONLY content in a bounded isolated memory timeline and deduplicates events', async () => {
    const emitted: unknown[] = [];
    const service = new WhatsAppGroupMessagesService(
      {
        get: (key: string) =>
          key === 'WHATSAPP_GROUPS_ENABLED' || key === 'WHATSAPP_GROUPS_RECEIVE_ENABLED'
            ? 'true'
            : 'false',
      } as never,
      {
        whatsAppConnection: {
          findMany: vi.fn().mockResolvedValue([{ id: '11111111-1111-4111-8111-111111111111' }]),
        },
      } as never,
      { emit: (event: unknown) => emitted.push(event) } as never,
      {
        rememberReference: vi.fn(),
        available: vi.fn().mockReturnValue(false),
        purgeConnection: vi.fn(),
      } as never,
      { isAuthorized: vi.fn().mockResolvedValue(true), assertAuthorized: vi.fn() } as never,
      { subscribe: vi.fn().mockReturnValue(() => undefined) } as never,
    );
    expect(await service.receive(message())).toMatchObject({
      processed: true,
      duplicate: false,
      storage: 'MEMORY',
    });
    expect(await service.receive(message())).toMatchObject({
      processed: true,
      duplicate: true,
      storage: 'MEMORY',
    });
    const page = await service.list(
      '11111111-1111-4111-8111-111111111111',
      '120363000001@g.us',
      undefined,
      50,
      'user',
    );
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({
      participantName: 'Ana',
      direction: 'INBOUND',
      text: 'mensagem de grupo',
    });
    expect(page.historyComplete).toBe(false);
    expect(emitted).toHaveLength(1);
  });

  it('fails closed before any lookup when group reception is disabled', async () => {
    const findMany = vi.fn();
    const service = new WhatsAppGroupMessagesService(
      { get: () => 'false' } as never,
      { whatsAppConnection: { findMany } } as never,
      { emit: vi.fn() } as never,
      {
        rememberReference: vi.fn(),
        available: vi.fn().mockReturnValue(false),
        purgeConnection: vi.fn(),
      } as never,
      { isAuthorized: vi.fn().mockResolvedValue(true), assertAuthorized: vi.fn() } as never,
      { subscribe: vi.fn().mockReturnValue(() => undefined) } as never,
    );
    await expect(service.receive(message())).resolves.toMatchObject({
      processed: false,
      reason: 'group_reception_disabled',
    });
    expect(findMany).not.toHaveBeenCalled();
  });

  it('does not persist, cache or emit for an unauthorized resolved connection', async () => {
    const emit = vi.fn();
    const rememberReference = vi.fn();
    const service = new WhatsAppGroupMessagesService(
      { get: () => 'true' } as never,
      {
        whatsAppConnection: {
          findMany: vi.fn().mockResolvedValue([{ id: '11111111-1111-4111-8111-111111111111' }]),
        },
        $transaction: vi.fn(),
      } as never,
      { emit } as never,
      { rememberReference, available: vi.fn(), purgeConnection: vi.fn() } as never,
      { isAuthorized: vi.fn().mockResolvedValue(false), assertAuthorized: vi.fn() } as never,
      { subscribe: vi.fn().mockReturnValue(() => undefined) } as never,
    );
    await expect(service.receive(message())).resolves.toEqual({
      processed: false,
      reason: 'group_connection_not_authorized',
    });
    expect(emit).not.toHaveBeenCalled();
    expect(rememberReference).not.toHaveBeenCalled();
  });

  it('fails closed when provider identity matches more than one stored connection', async () => {
    const isAuthorized = vi.fn();
    const service = new WhatsAppGroupMessagesService(
      { get: () => 'true' } as never,
      {
        whatsAppConnection: {
          findMany: vi.fn().mockResolvedValue([{ id: 'old' }, { id: 'replacement' }]),
        },
      } as never,
      { emit: vi.fn() } as never,
      { rememberReference: vi.fn(), available: vi.fn(), purgeConnection: vi.fn() } as never,
      { isAuthorized, assertAuthorized: vi.fn() } as never,
      { subscribe: vi.fn().mockReturnValue(() => undefined) } as never,
    );
    await expect(service.receive(message())).resolves.toEqual({
      processed: false,
      reason: 'connection_not_found',
    });
    expect(isAuthorized).not.toHaveBeenCalled();
  });
});
