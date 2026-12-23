import { describe, expect, it, vi } from 'vitest';
import { WhatsAppGroupIdentityResolverService } from './whatsapp-group-identity-resolver.service';

const connection = (id: string, phone = '5544999999999') => ({
  id,
  phone,
  providerUserId: null,
});

describe('WhatsAppGroupIdentityResolverService', () => {
  it('uses an exact session LID without another provider call', async () => {
    const userLid = vi.fn();
    const service = new WhatsAppGroupIdentityResolverService({ userLid } as never);

    await expect(
      service.resolve(connection('connection-a'), 'token', {
        JID: '5544999999999@s.whatsapp.net',
        LID: '123456789012345@lid',
      }),
    ).resolves.toEqual(new Set(['5544999999999@s.whatsapp.net', '123456789012345@lid']));
    expect(userLid).not.toHaveBeenCalled();
  });

  it('deduplicates concurrent PN to LID lookups and caches per connection', async () => {
    const userLid = vi.fn().mockResolvedValue({
      success: true,
      data: { jid: '5544999999999@s.whatsapp.net', lid: '123456789012345@lid' },
    });
    const service = new WhatsAppGroupIdentityResolverService({ userLid } as never);
    const target = connection('connection-a');

    const [first, second] = await Promise.all([
      service.resolve(target, 'token'),
      service.resolve(target, 'token'),
    ]);
    const third = await service.resolve(target, 'token');

    expect(first).toEqual(second);
    expect(third).toContain('123456789012345@lid');
    expect(userLid).toHaveBeenCalledTimes(1);
  });

  it('fails closed for ambiguous PN evidence, partial responses and divergence', async () => {
    const userLid = vi.fn().mockResolvedValue({
      success: true,
      data: { jid: '5511888888888@s.whatsapp.net', lid: '123456789012345@lid' },
    });
    const service = new WhatsAppGroupIdentityResolverService({ userLid } as never);

    const ambiguous = await service.resolve(connection('connection-a'), 'token', {
      Phone: '5511777777777',
      LID: '777777777777777@lid',
    });
    const divergent = await service.resolve(connection('connection-b'), 'token');
    userLid.mockResolvedValueOnce({ success: true, data: { lid: '999999999999999@lid' } });
    const partial = await service.resolve(connection('connection-c'), 'token');

    expect(ambiguous).not.toContain('123456789012345@lid');
    expect(ambiguous.size).toBe(0);
    expect(divergent).not.toContain('123456789012345@lid');
    expect(partial).not.toContain('999999999999999@lid');
    expect(userLid).toHaveBeenCalledTimes(2);
  });

  it('never interprets an LID local part as a phone number', async () => {
    const userLid = vi.fn();
    const service = new WhatsAppGroupIdentityResolverService({ userLid } as never);

    const result = await service.resolve(
      { id: 'connection-a', phone: null, providerUserId: '123456789012345@lid' },
      'token',
    );

    expect(result).toEqual(new Set(['123456789012345@lid']));
    expect(userLid).not.toHaveBeenCalled();
  });

  it('bounds the global lookup cache and keeps provider failures fail-closed', async () => {
    const userLid = vi.fn((_token: string, phone: string) =>
      Promise.resolve({
        success: true,
        data: { jid: `${phone}@s.whatsapp.net`, lid: `${phone}00@lid` },
      }),
    );
    const service = new WhatsAppGroupIdentityResolverService({ userLid } as never);

    for (let index = 0; index < 33; index += 1) {
      await service.resolve(
        connection(`connection-${index}`, `55449999${String(index).padStart(4, '0')}`),
        'token',
      );
    }
    await service.resolve(connection('connection-0', '554499990000'), 'token');
    userLid.mockRejectedValueOnce(new Error('timeout'));
    const failed = await service.resolve(
      connection('connection-timeout', '5544888888888'),
      'token',
    );

    expect(userLid).toHaveBeenCalledTimes(35);
    expect([...failed].some((jid) => jid.endsWith('@lid'))).toBe(false);
  });

  it('isolates cache and invalidation between connections', async () => {
    const userLid = vi.fn().mockResolvedValue({
      success: true,
      data: { jid: '5544999999999@s.whatsapp.net', lid: '123456789012345@lid' },
    });
    const service = new WhatsAppGroupIdentityResolverService({ userLid } as never);

    await service.resolve(connection('connection-a'), 'token-a');
    await service.resolve(connection('connection-b'), 'token-b');
    service.invalidate('connection-a');
    await service.resolve(connection('connection-a'), 'token-a');
    await service.resolve(connection('connection-b'), 'token-b');

    expect(userLid).toHaveBeenCalledTimes(3);
  });
});
