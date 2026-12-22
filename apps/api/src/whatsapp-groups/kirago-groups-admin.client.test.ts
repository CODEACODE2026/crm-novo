import { describe, expect, it, vi } from 'vitest';
import { KiragoGroupsClient } from './kirago-groups.client';

describe('KiragoGroupsClient administration contracts', () => {
  it('uses only the proved Swagger paths and exact field casing', async () => {
    const request = vi.fn(async (path: string, input: { body?: unknown }) => {
      void path;
      void input;
      return await Promise.resolve({ code: 200, success: true, data: { Details: 'ok' } });
    });
    const client = new KiragoGroupsClient({ request } as never);
    await client.create('token', 'Equipe', ['5544999999999']);
    await client.updateParticipants('token', '120@g.us', ['5544888888888'], 'promote');
    await client.updateName('token', '120@g.us', 'Novo nome');
    await client.updatePhoto('token', '120@g.us', 'data:image/jpeg;base64,YQ==');
    await client.updateDescription('token', '120@g.us', 'Descricao');
    await client.leave('token', '120@g.us');

    expect(request.mock.calls.map(([path]) => path)).toEqual([
      '/group/create',
      '/group/updateparticipants',
      '/group/name',
      '/group/photo',
      '/group/description',
      '/group/leave',
    ]);
    expect(request.mock.calls[1]?.[1]?.body).toEqual({
      GroupJID: '120@g.us',
      Phone: ['5544888888888'],
      Action: 'promote',
    });
    expect(request.mock.calls[4]?.[1]?.body).toEqual({
      groupjid: '120@g.us',
      description: 'Descricao',
    });
  });
});
