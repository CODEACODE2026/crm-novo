import { ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { KiragoProviderError } from '../whatsapp/kirago/kirago-provider.error';
import { WhatsAppGroupSendService } from './whatsapp-group-send.service';

const connectionId = '11111111-1111-4111-8111-111111111111';
const groupId = '22222222-2222-4222-8222-222222222222';
const requestId = '33333333-3333-4333-8333-333333333333';
const groupJid = '120363000001@g.us';

function harness(sendText: ReturnType<typeof vi.fn>) {
  let stored: Record<string, unknown> | null = null;
  const prisma = {
    whatsAppGroup: {
      upsert: vi.fn().mockResolvedValue({
        id: groupId,
        whatsAppConnectionId: connectionId,
        jid: groupJid,
        retentionPolicy: 'DAYS_7',
        fullHistoryQuotaMessages: 100_000,
        mediaRetentionEnabled: false,
        historyComplete: false,
        captureStartedAt: null,
        lastMessageAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    },
    whatsAppGroupMessage: {
      findUnique: vi.fn().mockImplementation(() => stored),
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockImplementation(({ data }: { data: Record<string, unknown> }) => {
        stored = { ...data, createdAt: new Date() };
        return stored;
      }),
      update: vi.fn().mockImplementation(({ data }: { data: Record<string, unknown> }) => {
        stored = { ...stored, ...data };
        return stored;
      }),
    },
  };
  const groups = {
    authorizeMessaging: vi.fn().mockResolvedValue({
      instanceToken: 'instance-token',
      group: {
        jid: groupJid,
        name: 'Operação',
        ownerJid: null,
        topic: null,
        participants: [{ jid: '5544999999999@s.whatsapp.net' }],
        participantCount: 1,
        selfRole: 'MEMBER',
        identityMatched: true,
        isAnnounce: false,
        isEphemeral: false,
        isLocked: false,
        disappearingTimer: null,
        groupCreated: null,
        nameSetAt: null,
        participantVersionId: null,
        announceVersionId: null,
      },
    }),
  };
  const service = new WhatsAppGroupSendService(
    {
      get: (key: string) =>
        ['WHATSAPP_GROUPS_SEND_TEXT_ENABLED', 'WHATSAPP_GROUPS_PERSISTENCE_ENABLED'].includes(key)
          ? 'true'
          : undefined,
    } as never,
    prisma as never,
    groups as never,
    { sendText } as never,
    { rememberBinary: vi.fn(), available: vi.fn().mockReturnValue(false) } as never,
    { emit: vi.fn() } as never,
  );
  return { service, prisma, groups };
}

function base64Decoder(maximumBytes = 16_777_216) {
  const service = new WhatsAppGroupSendService(
    {
      get: (key: string) =>
        key === 'WHATSAPP_GROUPS_MEDIA_MAX_FILE_BYTES' ? String(maximumBytes) : undefined,
    } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  return (value: string, mimeType = 'image/webp') =>
    (
      service as unknown as {
        decodeBase64(input: string, expectedMime: string): Buffer;
      }
    ).decodeBase64(value, mimeType);
}

describe('WhatsAppGroupSendService', () => {
  it('sends text to the exact group JID once and deduplicates the same request id', async () => {
    const sendText = vi.fn().mockResolvedValue({
      success: true,
      code: 200,
      data: { Id: 'provider-message-1' },
    });
    const { service } = harness(sendText);
    const input = { connectionId, requestId, type: 'TEXT' as const, text: 'Olá grupo' };

    await expect(service.send(groupJid, input)).resolves.toMatchObject({
      deduplicated: false,
      resent: false,
      message: { sendStatus: 'SENT', providerMessageId: 'provider-message-1' },
    });
    await expect(service.send(groupJid, input)).resolves.toMatchObject({
      deduplicated: true,
      resent: false,
    });
    expect(sendText).toHaveBeenCalledTimes(1);
    expect(sendText).toHaveBeenCalledWith('instance-token', {
      Phone: groupJid,
      Body: 'Olá grupo',
      Id: requestId,
    });
  });

  it('marks timeout as uncertain and never repeats the provider request', async () => {
    const sendText = vi
      .fn()
      .mockRejectedValue(new KiragoProviderError('KIRAGO_TIMEOUT', 'timeout'));
    const { service } = harness(sendText);
    const input = { connectionId, requestId, type: 'TEXT' as const, text: 'Uma vez' };

    await expect(service.send(groupJid, input)).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(service.send(groupJid, input)).resolves.toMatchObject({
      deduplicated: true,
      resent: false,
      message: { sendStatus: 'UNCERTAIN', sendErrorCode: 'KIRAGO_TIMEOUT' },
    });
    expect(sendText).toHaveBeenCalledTimes(1);
  });

  it('fails closed before group/provider lookup when the capability is disabled', async () => {
    const authorizeMessaging = vi.fn();
    const service = new WhatsAppGroupSendService(
      { get: () => 'false' } as never,
      {} as never,
      { authorizeMessaging } as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await expect(
      service.send(groupJid, { connectionId, requestId, type: 'TEXT', text: 'bloqueado' }),
    ).rejects.toThrow('Capability de envio desabilitada.');
    expect(authorizeMessaging).not.toHaveBeenCalled();
  });

  it('blocks send after scope revocation before persistence or provider effects', async () => {
    const sendText = vi.fn();
    const { service, prisma, groups } = harness(sendText);
    groups.authorizeMessaging.mockRejectedValueOnce(
      new ForbiddenException('Grupos nao autorizados para esta conexao.'),
    );

    await expect(
      service.send(groupJid, { connectionId, requestId, type: 'TEXT', text: 'bloqueado' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.whatsAppGroup.upsert).not.toHaveBeenCalled();
    expect(prisma.whatsAppGroupMessage.create).not.toHaveBeenCalled();
    expect(sendText).not.toHaveBeenCalled();
  });

  it('accepts canonical raw Base64 and data URIs without changing the media content', () => {
    const decode = base64Decoder();
    const content = Buffer.from('private-sticker');
    const encoded = content.toString('base64');

    expect(decode(encoded)).toEqual(content);
    expect(decode(`data:IMAGE/WEBP;base64,${encoded}`)).toEqual(content);
  });

  it.each([
    ['', 'image/webp'],
    ['YQ=', 'image/webp'],
    ['YQ======', 'image/webp'],
    ['Y=Q=', 'image/webp'],
    ['YQ==AAAA', 'image/webp'],
    ['YQ!@', 'image/webp'],
    ['data:image/webp,YQ==', 'image/webp'],
    ['data:image/png;base64,YQ==', 'image/webp'],
    ['data:image/webp;base64,YQ===', 'image/webp'],
  ])('rejects malformed or mismatched Base64 input %#', (value, mimeType) => {
    expect(() => base64Decoder()(value, mimeType)).toThrow();
  });

  it('rejects encoded content above the configured byte limit before decoding', () => {
    const decode = base64Decoder(3);
    expect(() => decode(Buffer.from('four').toString('base64'))).toThrow('Base64 invalido.');
  });

  it('scans a large hostile Base64 input in bounded linear time', () => {
    const decode = base64Decoder();
    const hostile = `${'A'.repeat(999_996)}====`;
    const startedAt = performance.now();

    expect(() => decode(hostile)).toThrow('Base64 invalido.');
    expect(performance.now() - startedAt).toBeLessThan(1_000);
  });

  it('downloads a sticker only from the private cached reference and verifies integrity', async () => {
    const content = Buffer.from('private-sticker');
    const downloadSticker = vi.fn().mockResolvedValue({
      success: true,
      code: 200,
      data: { Data: content.toString('base64'), Mimetype: 'image/webp' },
    });
    const reference = vi.fn().mockReturnValue({
      type: 'STICKER',
      payload: {
        Url: 'https://provider.invalid/private',
        DirectPath: '/private',
        MediaKey: 'never-exposed',
        Mimetype: 'image/webp',
        FileEncSHA256: 'encrypted',
        FileSHA256: createHash('sha256').update(content).digest('base64'),
        FileLength: content.length,
      },
    });
    const rememberBinary = vi.fn();
    const service = new WhatsAppGroupSendService(
      {
        get: (key: string) =>
          key === 'WHATSAPP_GROUPS_MEDIA_DOWNLOAD_ENABLED' ? 'true' : undefined,
      } as never,
      {
        whatsAppGroupMessage: {
          findFirst: vi.fn().mockResolvedValue({
            id: '55555555-5555-4555-8555-555555555555',
            type: 'STICKER',
            expiresAt: null,
          }),
        },
      } as never,
      {
        authorizeMessaging: vi
          .fn()
          .mockResolvedValue({ instanceToken: 'instance-token', group: { jid: groupJid } }),
      } as never,
      { downloadSticker } as never,
      { binary: vi.fn().mockReturnValue(null), reference, rememberBinary } as never,
      {} as never,
    );

    await expect(
      service.media(connectionId, groupJid, '55555555-5555-4555-8555-555555555555'),
    ).resolves.toMatchObject({ mimeType: 'image/webp', buffer: content });
    expect(downloadSticker).toHaveBeenCalledWith(
      'instance-token',
      expect.objectContaining({ MediaKey: 'never-exposed' }),
    );
    expect(rememberBinary).toHaveBeenCalledWith(
      expect.objectContaining({ connectionId, groupJid, buffer: content }),
    );
  });

  it('blocks media retrieval after scope revocation before cache, database or provider effects', async () => {
    const findFirst = vi.fn();
    const binary = vi.fn();
    const downloadSticker = vi.fn();
    const service = new WhatsAppGroupSendService(
      {
        get: (key: string) =>
          key === 'WHATSAPP_GROUPS_MEDIA_DOWNLOAD_ENABLED' ? 'true' : undefined,
      } as never,
      { whatsAppGroupMessage: { findFirst } } as never,
      {
        authorizeMessaging: vi
          .fn()
          .mockRejectedValue(new ForbiddenException('Grupos nao autorizados para esta conexao.')),
      } as never,
      { downloadSticker } as never,
      { binary } as never,
      {} as never,
    );

    await expect(service.media(connectionId, groupJid, requestId)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(findFirst).not.toHaveBeenCalled();
    expect(binary).not.toHaveBeenCalled();
    expect(downloadSticker).not.toHaveBeenCalled();
  });
});
