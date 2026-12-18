import { GUARDS_METADATA } from '@nestjs/common/constants';
import { describe, expect, it, vi } from 'vitest';
import { AdminGuard } from '../auth/admin.guard';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { ReferralsController } from './referrals.controller';

describe('ReferralsController management contract', () => {
  it('keeps every referral operation behind JWT and admin authorization', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, ReferralsController)).toEqual([
      JwtAuthGuard,
      AdminGuard,
    ]);
  });

  it('forwards the authenticated actor to manual creation, pending edit, and soft deletion', async () => {
    const service = {
      createManual: vi.fn().mockResolvedValue({ id: 'referral-id' }),
      update: vi.fn().mockResolvedValue({ id: 'referral-id' }),
      delete: vi.fn().mockResolvedValue({ id: 'referral-id', deletedAt: new Date().toISOString() }),
    };
    const controller = new ReferralsController(service as never);
    const request = { user: { id: 'actor-id', role: 'ADMIN' } } as never;
    const createDto = {
      referredClientId: '11111111-1111-4111-8111-111111111111',
      referredClientReferenceId: '44444444-4444-4444-8444-444444444444',
      referrerClientId: '22222222-2222-4222-8222-222222222222',
      rewardType: 'FREE_MONTH' as const,
    };
    const updateDto = {
      referrerClientId: '33333333-3333-4333-8333-333333333333',
      rewardType: 'FREE_MONTH' as const,
      expectedUpdatedAt: '2026-10-19T00:00:00.000Z',
    };
    const deleteDto = {
      reason: 'Cadastro incorreto.',
      expectedUpdatedAt: '2026-10-19T00:00:00.000Z',
    };

    await controller.create(createDto, request);
    await controller.update('referral-id', updateDto, request);
    await controller.delete('referral-id', deleteDto, request);

    expect(service.createManual).toHaveBeenCalledWith(createDto, 'actor-id');
    expect(service.update).toHaveBeenCalledWith('referral-id', updateDto, 'actor-id');
    expect(service.delete).toHaveBeenCalledWith('referral-id', deleteDto, 'actor-id');
  });

  it('loads reward options from the authoritative referral service', async () => {
    const service = {
      rewardOptions: vi.fn().mockResolvedValue({ referralId: 'referral-id', references: [] }),
    };
    const controller = new ReferralsController(service as never);

    await controller.rewardOptions('referral-id');

    expect(service.rewardOptions).toHaveBeenCalledWith('referral-id');
  });
});
