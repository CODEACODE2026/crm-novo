import { describe, expect, it } from 'vitest';
import { WhatsAppGroupMediaCacheService } from './whatsapp-group-media-cache.service';

const metadata = {
  Url: 'https://provider.invalid/media',
  DirectPath: '/private/media',
  MediaKey: 'private-key',
  Mimetype: 'image/jpeg',
  FileEncSHA256: 'encrypted-hash',
  FileSHA256: 'plain-hash',
  FileLength: 4,
};

describe('WhatsAppGroupMediaCacheService', () => {
  it('keeps provider secrets private and resolves only the exact message scope', () => {
    const cache = new WhatsAppGroupMediaCacheService({ get: () => undefined } as never);
    expect(
      cache.rememberReference({
        messageId: 'message-1',
        connectionId: 'connection-1',
        groupJid: '120363000001@g.us',
        type: 'IMAGE',
        payload: metadata,
      }),
    ).toBe(true);
    expect(cache.available('message-1', 'connection-1', '120363000001@g.us')).toBe(true);
    expect(cache.reference('message-1', 'other', '120363000001@g.us')).toBeNull();
    expect(cache.reference('message-1', 'connection-1', '120363000001@g.us')).toMatchObject({
      type: 'IMAGE',
      payload: metadata,
    });
  });

  it('rejects non-HTTPS provider URLs and enforces the global byte quota', () => {
    const cache = new WhatsAppGroupMediaCacheService({
      get: (key: string) =>
        key === 'WHATSAPP_GROUPS_MEDIA_CACHE_MAX_BYTES'
          ? '4'
          : key === 'WHATSAPP_GROUPS_MEDIA_MAX_FILE_BYTES'
            ? '4'
            : undefined,
    } as never);
    expect(
      cache.rememberReference({
        messageId: 'bad',
        connectionId: 'connection-1',
        groupJid: '120363000001@g.us',
        type: 'IMAGE',
        payload: { ...metadata, Url: 'http://internal.invalid/media' },
      }),
    ).toBe(false);
    expect(
      cache.rememberBinary({
        messageId: 'binary-1',
        connectionId: 'connection-1',
        groupJid: '120363000001@g.us',
        mimeType: 'image/jpeg',
        buffer: Buffer.from('1234'),
      }),
    ).toBe(true);
    expect(
      cache.rememberBinary({
        messageId: 'binary-2',
        connectionId: 'connection-1',
        groupJid: '120363000001@g.us',
        mimeType: 'image/jpeg',
        buffer: Buffer.from('5678'),
      }),
    ).toBe(true);
    expect(cache.binary('binary-1', 'connection-1', '120363000001@g.us')).toBeNull();
    expect(cache.binary('binary-2', 'connection-1', '120363000001@g.us')?.buffer.toString()).toBe(
      '5678',
    );
  });
});
