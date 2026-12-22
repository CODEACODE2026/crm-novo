import { describe, expect, it, vi } from 'vitest';
import { KiragoGroupsClient } from './kirago-groups.client';

describe('KiragoGroupsClient', () => {
  it('uses only the documented read-only group contracts with instance authentication', async () => {
    const request = vi.fn().mockResolvedValue({ success: true, data: {} });
    const client = new KiragoGroupsClient({ request } as never);

    await client.list('instance-token');
    await client.info('instance-token', '120363000000@g.us');
    await client.identity('instance-token');

    expect(request).toHaveBeenNthCalledWith(1, '/group/list', {
      headers: { token: 'instance-token' },
      authFailureCode: 'KIRAGO_INSTANCE_AUTH_FAILED',
    });
    expect(request).toHaveBeenNthCalledWith(2, '/group/info?groupJID=120363000000%40g.us', {
      headers: { token: 'instance-token' },
      authFailureCode: 'KIRAGO_INSTANCE_AUTH_FAILED',
    });
    expect(request).toHaveBeenNthCalledWith(3, '/session/status', {
      headers: { token: 'instance-token' },
      authFailureCode: 'KIRAGO_INSTANCE_AUTH_FAILED',
    });
  });

  it('keeps the avatar success response unknown while preferring preview and base64', async () => {
    const request = vi.fn().mockResolvedValue({ base64: 'data:image/jpeg;base64,abc' });
    const client = new KiragoGroupsClient({ request } as never);

    await client.avatar('instance-token', '120363000000@g.us');

    expect(request).toHaveBeenCalledWith(
      '/group/avatar?groupJID=120363000000%40g.us&preview=true&base64=true',
      {
        headers: { token: 'instance-token' },
        authFailureCode: 'KIRAGO_INSTANCE_AUTH_FAILED',
      },
    );
  });
});
