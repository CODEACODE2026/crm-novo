import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma, type ReferralStatus } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { parseBusinessDate } from '../clients/utils/business-date';
import { ReferralsService } from './referrals.service';

const actorUserId = '22222222-2222-4222-8222-222222222222';

type TestClient = {
  id: string;
  name: string;
  phone: string;
  phoneNormalized: string;
  email: string | null;
  reference: string;
  planId: string;
  recurringValue: Prisma.Decimal;
  dueDate: Date;
  billingAnchorDay: number;
  billingNoticeDays: number;
  notes: string | null;
  status: 'PENDENTE_PAGAMENTO' | 'ATIVO' | 'INATIVO' | 'CANCELADO';
  createdAt: Date;
  updatedAt: Date;
};

type TestReferral = Record<string, unknown>;
type MockTx = Record<string, unknown> & {
  $transaction: <T>(input: Promise<T>[] | ((client: MockTx) => Promise<T>)) => Promise<T | T[]>;
};

function createReferralPrisma() {
  const clients: TestClient[] = [
    {
      id: '11111111-1111-4111-8111-111111111111',
      name: 'Bruno',
      phone: '(11) 99999-9999',
      phoneNormalized: '5511999999999',
      email: null,
      reference: 'BRU-001',
      planId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      recurringValue: new Prisma.Decimal('100.00'),
      dueDate: parseBusinessDate('2026-10-10'),
      billingAnchorDay: 10,
      billingNoticeDays: 3,
      notes: null,
      status: 'ATIVO',
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    {
      id: '33333333-3333-4333-8333-333333333333',
      name: 'Joao',
      phone: '(11) 98888-8888',
      phoneNormalized: '5511988888888',
      email: null,
      reference: 'JOA-001',
      planId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      recurringValue: new Prisma.Decimal('100.00'),
      dueDate: parseBusinessDate('2026-10-10'),
      billingAnchorDay: 10,
      billingNoticeDays: 3,
      notes: null,
      status: 'PENDENTE_PAGAMENTO',
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    {
      id: '44444444-4444-4444-8444-444444444444',
      name: 'Ana',
      phone: '(11) 97777-7777',
      phoneNormalized: '5511977777777',
      email: null,
      reference: 'ANA-001',
      planId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      recurringValue: new Prisma.Decimal('100.00'),
      dueDate: parseBusinessDate('2026-01-31'),
      billingAnchorDay: 31,
      billingNoticeDays: 3,
      notes: null,
      status: 'ATIVO',
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  ];
  const referrals: TestReferral[] = [];
  const clientReferences = clients.map((client) => ({
    id: `ref-${client.id}`,
    clientId: client.id,
    reference: client.reference,
    planId: client.planId,
    plan: { id: client.planId, name: 'Plano teste' },
    recurringValue: client.recurringValue,
    dueDate: client.dueDate,
    billingAnchorDay: client.billingAnchorDay,
    billingNoticeDays: client.billingNoticeDays,
    notes: client.notes,
    status: client.status,
    createdAt: client.createdAt,
    updatedAt: client.updatedAt,
  }));
  const events: Array<Record<string, unknown>> = [];
  const contingencyEvents: Array<Record<string, unknown>> = [];
  const history: Array<Record<string, unknown>> = [];
  const renewals: Array<Record<string, unknown>> = [];
  const receivables: Array<
    Record<string, unknown> & {
      clientId: string;
      clientReferenceId: string;
      purpose: string;
      status: string;
      clientReference?: (typeof clientReferences)[number];
    }
  > = [];
  const transactions: Array<Record<string, unknown>> = [];
  const messageDispatchUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
  const referralUpdateMany = vi.fn(
    ({
      where,
      data,
    }: {
      where: {
        id: string;
        status?: string | { in: string[] };
        updatedAt?: Date;
        deletedAt?: null;
        appliedAt?: null;
        rewardClientReferenceId?: null;
        appliedPreviousDueDate?: null;
        appliedNewDueDate?: null;
        qualificationReceivableId?: string;
      };
      data: object;
    }) => {
      const referral = referrals.find(
        (item) =>
          item.id === where.id &&
          (where.status === undefined ||
            item.status === where.status ||
            (typeof where.status !== 'string' &&
              where.status.in.includes(item.status as string))) &&
          (where.deletedAt === undefined ||
            (where.deletedAt === null ? item.deletedAt === null : item.deletedAt !== null)) &&
          (where.appliedAt !== null || item.appliedAt === null) &&
          (where.rewardClientReferenceId !== null || item.rewardClientReferenceId === null) &&
          (where.appliedPreviousDueDate !== null || item.appliedPreviousDueDate === null) &&
          (where.appliedNewDueDate !== null || item.appliedNewDueDate === null) &&
          (where.qualificationReceivableId === undefined ||
            item.qualificationReceivableId === where.qualificationReceivableId) &&
          (where.updatedAt === undefined ||
            (item.updatedAt as Date).getTime() === where.updatedAt.getTime()),
      );
      if (!referral) return Promise.resolve({ count: 0 });
      Object.assign(referral, data, {
        updatedAt: new Date((referral.updatedAt as Date).getTime() + 1),
      });
      return Promise.resolve({ count: 1 });
    },
  );

  const withReferences = (client: TestClient | undefined) =>
    client
      ? {
          ...client,
          references: clientReferences.filter((reference) => reference.clientId === client.id),
        }
      : null;

  const includeClients = (referral: Record<string, unknown>) => ({
    ...referral,
    referredClient: withReferences(
      clients.find((client) => client.id === referral.referredClientId),
    ),
    referrerClient: withReferences(
      clients.find((client) => client.id === referral.referrerClientId),
    ),
    rewardClientReference:
      clientReferences.find((reference) => reference.id === referral.rewardClientReferenceId) ??
      null,
    referredClientReference:
      clientReferences.find((reference) => reference.id === referral.referredClientReferenceId) ??
      null,
  });

  const tx: MockTx = {
    $queryRaw: vi.fn().mockResolvedValue([{ state: 'NORMAL' }]),
    $executeRaw: vi.fn().mockResolvedValue(1),
    client: {
      findUnique: ({ where }: { where: { id: string } }) =>
        Promise.resolve(clients.find((client) => client.id === where.id) ?? null),
      update: ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const client = clients.find((item) => item.id === where.id);
        if (!client) throw new Error('missing client');
        Object.assign(client, data);
        return Promise.resolve(client);
      },
    },
    referralContingencyEvent: {
      createMany: ({ data }: { data: Record<string, unknown> }) => {
        if (!contingencyEvents.some((event) => event.idempotencyKey === data.idempotencyKey)) {
          contingencyEvents.push(data);
        }
        return Promise.resolve({ count: 1 });
      },
    },
    clientReference: {
      findFirst: ({
        where,
      }: {
        where: { id?: string; clientId?: string; status?: { in: string[] } };
      }) =>
        Promise.resolve(
          clientReferences.find(
            (reference) =>
              (where.id === undefined || reference.id === where.id) &&
              (where.clientId === undefined || reference.clientId === where.clientId) &&
              (where.status?.in === undefined || where.status.in.includes(reference.status)),
          ) ?? null,
        ),
      update: ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const reference = clientReferences.find((item) => item.id === where.id);
        if (!reference) throw new Error('missing reference');
        Object.assign(reference, data);
        return Promise.resolve(reference);
      },
      findMany: ({ where }: { where: { clientId: string } }) =>
        Promise.resolve(
          clientReferences.filter((reference) => reference.clientId === where.clientId),
        ),
    },
    referral: {
      create: ({ data }: { data: Record<string, unknown> }) => {
        if (
          referrals.some(
            (referral) =>
              referral.referredClientReferenceId === data.referredClientReferenceId &&
              !referral.deletedAt,
          )
        ) {
          throw new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
            code: 'P2002',
            clientVersion: 'test',
            meta: { target: ['referredClientReferenceId'] },
          });
        }

        const referral = {
          id: `ref-${referrals.length + 1}`,
          status: 'PENDING',
          origin: 'AUTOMATIC',
          rewardType: 'FREE_MONTH',
          rewardValue: null,
          rewardDescription: null,
          qualifiedAt: null,
          appliedAt: null,
          canceledAt: null,
          cancellationReason: null,
          qualificationReceivableId: null,
          rewardClientReferenceId: null,
          canceledByUserId: null,
          deletedAt: null,
          deletionReason: null,
          deletedByUserId: null,
          supersedesReferralId: null,
          appliedPreviousDueDate: null,
          appliedNewDueDate: null,
          createdAt: new Date('2026-09-12T00:00:00.000Z'),
          updatedAt: new Date('2026-09-12T00:00:00.000Z'),
          ...data,
        };
        referrals.push(referral);
        return Promise.resolve(referral);
      },
      findUnique: ({
        where,
        include,
      }: {
        where: { id?: string; referredClientReferenceId?: string };
        include?: unknown;
      }) => {
        const referral =
          referrals.find(
            (item) =>
              (where.id === undefined || item.id === where.id) &&
              (where.referredClientReferenceId === undefined ||
                item.referredClientReferenceId === where.referredClientReferenceId),
          ) ?? null;
        return Promise.resolve(referral && include ? includeClients(referral) : referral);
      },
      findUniqueOrThrow: ({ where, include }: { where: { id: string }; include?: unknown }) => {
        const referral = referrals.find((item) => item.id === where.id);
        if (!referral) throw new Error('missing referral');
        return Promise.resolve(include ? includeClients(referral) : referral);
      },
      findFirst: ({
        where,
        include,
      }: {
        where: {
          id?: { not?: string };
          referredClientId?: string;
          referredClientReferenceId?: string;
          status?: string | { in?: string[] };
          deletedAt?: null | { not?: null };
          qualificationReceivableId?: { not?: null };
        };
        include?: unknown;
      }) => {
        const statusValues = typeof where.status === 'string' ? null : where.status?.in;
        const referral =
          referrals.find(
            (item) =>
              (where.id?.not === undefined || item.id !== where.id.not) &&
              (where.referredClientId === undefined ||
                item.referredClientId === where.referredClientId) &&
              (where.referredClientReferenceId === undefined ||
                item.referredClientReferenceId === where.referredClientReferenceId) &&
              (where.status === undefined ||
                item.status === where.status ||
                statusValues?.includes(item.status as string)) &&
              (where.deletedAt !== null || item.deletedAt === null) &&
              (where.deletedAt?.not === undefined || item.deletedAt !== null) &&
              (where.qualificationReceivableId?.not === undefined ||
                item.qualificationReceivableId !== null),
          ) ?? null;
        return Promise.resolve(referral && include ? includeClients(referral) : referral);
      },
      updateMany: referralUpdateMany,
      update: ({
        where,
        data,
        include,
      }: {
        where: { id: string };
        data: Record<string, unknown>;
        include?: unknown;
      }) => {
        const referral = referrals.find((item) => item.id === where.id);
        if (!referral) throw new Error('missing referral');
        const rewardClientReference = data.rewardClientReference as
          { connect?: { id: string } } | undefined;
        Object.assign(referral, data, {
          ...(rewardClientReference?.connect
            ? { rewardClientReferenceId: rewardClientReference.connect.id }
            : {}),
        });
        return Promise.resolve(include ? includeClients(referral) : referral);
      },
      count: ({ where }: { where?: { status?: string; appliedAt?: null } } = {}) =>
        Promise.resolve(
          referrals.filter(
            (referral) =>
              (!where?.status || referral.status === where.status) &&
              (where?.appliedAt !== null || referral.appliedAt === null),
          ).length,
        ),
      findMany: () => Promise.resolve(referrals.map(includeClients)),
    },
    clientEvent: {
      create: ({ data }: { data: Record<string, unknown> }) => {
        events.push(data);
        return Promise.resolve(data);
      },
      createMany: ({ data }: { data: Array<Record<string, unknown>> }) => {
        events.push(...data);
        return Promise.resolve({ count: data.length });
      },
    },
    referralHistory: {
      create: ({ data }: { data: Record<string, unknown> }) => {
        const entry = { id: `history-${history.length + 1}`, createdAt: new Date(), ...data };
        history.push(entry);
        return Promise.resolve(entry);
      },
    },
    messageDispatch: {
      updateMany: messageDispatchUpdateMany,
    },
    receivable: {
      findFirst: ({ where }: { where: Record<string, unknown> }) => {
        const clientReferenceWhere = where.clientReference as { status?: string } | undefined;
        const found = receivables.find(
          (receivable) =>
            (where.id === undefined || receivable.id === where.id) &&
            receivable.clientId === where.clientId &&
            (where.clientReferenceId === undefined ||
              receivable.clientReferenceId === where.clientReferenceId) &&
            receivable.purpose === where.purpose &&
            (where.status === undefined || receivable.status === where.status) &&
            (clientReferenceWhere?.status === undefined ||
              receivable.clientReference?.status === clientReferenceWhere.status),
        );
        if (found) return Promise.resolve(found);

        if (where.id && where.clientReferenceId && where.status === 'PAGO') {
          const clientReference = clientReferences.find(
            (reference) => reference.id === where.clientReferenceId,
          );
          return Promise.resolve(
            clientReference
              ? {
                  id: where.id,
                  clientId: where.clientId,
                  clientReferenceId: where.clientReferenceId,
                  purpose: where.purpose,
                  status: where.status,
                  clientReference,
                }
              : null,
          );
        }

        return Promise.resolve(null);
      },
      findMany: ({ where }: { where: Record<string, unknown> }) =>
        Promise.resolve(
          receivables.filter(
            (receivable) =>
              receivable.clientId === where.clientId &&
              receivable.clientReferenceId === where.clientReferenceId &&
              receivable.purpose === where.purpose,
          ),
        ),
    },
    $transaction: async <T>(input: Promise<T>[] | ((client: MockTx) => Promise<T>)) =>
      Array.isArray(input) ? Promise.all(input) : input(tx),
  };

  const prisma = tx as unknown;

  return {
    clientReferences,
    clients,
    contingencyEvents,
    events,
    history,
    prisma,
    receivables,
    referrals,
    renewals,
    messageDispatchUpdateMany,
    referralUpdateMany,
    transactions,
  };
}

function createReferralListPrisma(statuses: ReferralStatus[]) {
  const referrerBruno = {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'Bruno',
    phone: '(11) 99999-9999',
    phoneNormalized: '5511999999999',
    reference: 'BRU-001',
    status: 'ATIVO',
    references: [
      {
        id: 'ref-bruno',
        reference: 'BRU-001',
        dueDate: parseBusinessDate('2026-10-10'),
        billingAnchorDay: 10,
        status: 'ATIVO',
      },
    ],
  };
  const referrerSoraia = {
    ...referrerBruno,
    id: '33333333-3333-4333-8333-333333333333',
    name: 'Soraia',
    phoneNormalized: '5511988888888',
    reference: 'SOR-001',
    references: [
      {
        id: 'ref-soraia',
        reference: 'SOR-001',
        dueDate: parseBusinessDate('2026-10-15'),
        billingAnchorDay: 15,
        status: 'ATIVO',
      },
    ],
  };
  const referrals = statuses.map((status, index) => {
    const referredClient = {
      ...referrerBruno,
      id: `aaaaaaaa-aaaa-4aaa-8aaa-${String(index + 1).padStart(12, '0')}`,
      name: index % 2 === 0 ? `Cliente Bruno ${index + 1}` : `Cliente Soraia ${index + 1}`,
      phoneNormalized: `5511977${String(index + 1).padStart(7, '0')}`,
      reference: index % 2 === 0 ? `CBR-${index + 1}` : `SOR-${index + 1}`,
      references: [
        {
          id: `ref-referred-${index + 1}`,
          reference: index % 2 === 0 ? `CBR-${index + 1}` : `SOR-${index + 1}`,
          dueDate: parseBusinessDate('2026-11-10'),
          billingAnchorDay: 10,
          status: 'ATIVO',
        },
      ],
    };
    const referrerClient = index < 18 ? referrerBruno : referrerSoraia;

    return {
      id: `bbbbbbbb-bbbb-4bbb-8bbb-${String(index + 1).padStart(12, '0')}`,
      referredClientId: referredClient.id,
      referredClientReferenceId: referredClient.references[0]!.id,
      referrerClientId: referrerClient.id,
      status,
      rewardType: 'FREE_MONTH',
      rewardValue: null,
      rewardDescription: null,
      qualifiedAt: status === 'PENDING' ? null : new Date('2026-09-12T00:00:00.000Z'),
      appliedAt: status === 'REWARDED' ? new Date('2026-09-13T00:00:00.000Z') : null,
      canceledAt: status === 'CANCELED' ? new Date('2026-09-14T00:00:00.000Z') : null,
      cancellationReason: status === 'CANCELED' ? 'Cancelada em teste.' : null,
      appliedPreviousDueDate: null,
      appliedNewDueDate: null,
      rewardClientReferenceId: null,
      rewardClientReference: null,
      referredClientReference: referredClient.references[0]!,
      referredClient,
      referrerClient,
      createdAt: new Date(`2026-09-${String(index + 1).padStart(2, '0')}T00:00:00.000Z`),
      updatedAt: new Date(`2026-09-${String(index + 1).padStart(2, '0')}T00:00:00.000Z`),
    };
  });

  const matchesText = (value: string, filter: { contains: string }) =>
    value.toLocaleLowerCase().includes(filter.contains.toLocaleLowerCase());
  const matchesReference = (
    references: Array<{ reference: string }>,
    filter: { some: { reference: { contains: string } } },
  ) => references.some((reference) => matchesText(reference.reference, filter.some.reference));
  const matchesWhere = (
    referral: (typeof referrals)[number],
    where: Record<string, unknown>,
  ): boolean => {
    if (Array.isArray(where.AND)) {
      return where.AND.every((item): boolean =>
        matchesWhere(referral, item as Record<string, unknown>),
      );
    }

    if (Array.isArray(where.OR)) {
      return where.OR.some((item): boolean =>
        matchesWhere(referral, item as Record<string, unknown>),
      );
    }

    if (where.status && referral.status !== where.status) return false;
    if (where.referrerClientId && referral.referrerClientId !== where.referrerClientId) {
      return false;
    }
    if (where.referredClient) {
      const clientWhere = where.referredClient as {
        name?: { contains: string };
        phoneNormalized?: { contains: string };
        references?: { some: { reference: { contains: string } } };
      };

      if (clientWhere.name && !matchesText(referral.referredClient.name, clientWhere.name)) {
        return false;
      }
      if (
        clientWhere.phoneNormalized &&
        !referral.referredClient.phoneNormalized.includes(clientWhere.phoneNormalized.contains)
      ) {
        return false;
      }
      if (
        clientWhere.references &&
        !matchesReference(referral.referredClient.references, clientWhere.references)
      ) {
        return false;
      }
    }
    if (where.referredClientReference) {
      const referenceWhere = where.referredClientReference as {
        reference?: { contains: string };
      };
      if (
        referenceWhere.reference &&
        !matchesText(referral.referredClientReference.reference, referenceWhere.reference)
      ) {
        return false;
      }
    }
    if (where.referrerClient) {
      const clientWhere = where.referrerClient as {
        name?: { contains: string };
        phoneNormalized?: { contains: string };
        references?: { some: { reference: { contains: string } } };
      };

      if (clientWhere.name && !matchesText(referral.referrerClient.name, clientWhere.name)) {
        return false;
      }
      if (
        clientWhere.phoneNormalized &&
        !referral.referrerClient.phoneNormalized.includes(clientWhere.phoneNormalized.contains)
      ) {
        return false;
      }
      if (
        clientWhere.references &&
        !matchesReference(referral.referrerClient.references, clientWhere.references)
      ) {
        return false;
      }
    }

    return true;
  };
  const filtered = (where: Record<string, unknown> = {}) =>
    referrals.filter((referral) => matchesWhere(referral, where));
  const referral = {
    count: vi.fn(({ where }: { where?: Record<string, unknown> } = {}) =>
      Promise.resolve(filtered(where).length),
    ),
    findMany: vi.fn(
      ({
        skip = 0,
        take = 100,
        where,
      }: {
        skip?: number;
        take?: number;
        where?: Record<string, unknown>;
      }) =>
        Promise.resolve(
          [...filtered(where)]
            .sort(
              (left, right) =>
                right.createdAt.getTime() - left.createdAt.getTime() ||
                right.id.localeCompare(left.id),
            )
            .slice(skip, skip + take),
        ),
    ),
  };

  return {
    referrerBruno,
    referrals,
    prisma: {
      referral,
      $transaction: <T>(items: Array<Promise<T>>) => Promise.all(items),
    },
  };
}

describe('ReferralsService', () => {
  it('paginates referrals with a real total and stable page windows', async () => {
    const fake = createReferralListPrisma(Array.from({ length: 27 }, () => 'PENDING'));
    const service = new ReferralsService(fake.prisma as never);

    const pageOne = await service.list({ page: 1, pageSize: 10 });
    const pageTwo = await service.list({ page: 2, pageSize: 10 });
    const pageThree = await service.list({ page: 3, pageSize: 10 });

    expect(pageOne.items).toHaveLength(10);
    expect(pageTwo.items).toHaveLength(10);
    expect(pageThree.items).toHaveLength(7);
    expect(pageOne.pagination).toEqual({ page: 1, pageSize: 10, total: 27, totalPages: 3 });
    expect(pageTwo.pagination).toEqual({ page: 2, pageSize: 10, total: 27, totalPages: 3 });
    expect(pageThree.pagination).toEqual({ page: 3, pageSize: 10, total: 27, totalPages: 3 });
    expect(fake.prisma.referral.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ skip: 10, take: 10 }),
    );
    expect(fake.prisma.referral.count).toHaveBeenCalledWith({ where: { deletedAt: null } });
  });

  it('applies search, referrer and status filters to findMany and count', async () => {
    const fake = createReferralListPrisma([
      'PENDING',
      'QUALIFIED',
      'REWARDED',
      'CANCELED',
      'QUALIFIED',
      'PENDING',
    ]);
    const service = new ReferralsService(fake.prisma as never);

    const result = await service.list({
      page: 1,
      pageSize: 10,
      referrerClientId: fake.referrerBruno.id,
      search: 'CBR-5',
      status: 'QUALIFIED',
    });

    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ status: 'QUALIFIED' });
    const findManyCall = fake.prisma.referral.findMany.mock.calls[0]?.[0] as {
      where: Record<string, unknown>;
    };
    const countCall = fake.prisma.referral.count.mock.calls[0]?.[0] as {
      where: Record<string, unknown>;
    };

    expect(findManyCall.where).toMatchObject({
      referrerClientId: fake.referrerBruno.id,
      status: 'QUALIFIED',
    });
    expect(countCall.where).toMatchObject({
      referrerClientId: fake.referrerBruno.id,
      status: 'QUALIFIED',
    });
    expect(Array.isArray(findManyCall.where.OR)).toBe(true);
    expect(Array.isArray(countCall.where.OR)).toBe(true);
    expect(result.pagination).toMatchObject({ total: 1, totalPages: 1 });
  });

  it('summarizes filtered referrals independently from page and status filters', async () => {
    const fake = createReferralListPrisma([
      ...Array.from({ length: 10 }, () => 'PENDING' as const),
      ...Array.from({ length: 6 }, () => 'QUALIFIED' as const),
      ...Array.from({ length: 5 }, () => 'REWARDED' as const),
      ...Array.from({ length: 4 }, () => 'CANCELED' as const),
    ]);
    const service = new ReferralsService(fake.prisma as never);

    const all = await service.summary({ page: 1, pageSize: 10 });
    const pageThreeQualified = await service.summary({
      page: 3,
      pageSize: 10,
      status: 'QUALIFIED',
    });
    const bruno = await service.summary({ referrerClientId: fake.referrerBruno.id });

    expect(all).toEqual({
      awaitingReward: 6,
      canceled: 4,
      pending: 10,
      qualified: 6,
      rewarded: 5,
      total: 25,
    });
    expect(pageThreeQualified).toEqual(all);
    expect(bruno).toEqual({
      awaitingReward: 6,
      canceled: 0,
      pending: 10,
      qualified: 6,
      rewarded: 2,
      total: 18,
    });
  });

  it('keeps clients without referral unchanged', async () => {
    const fake = createReferralPrisma();
    const service = new ReferralsService(fake.prisma as never);

    await expect(
      service.createPending(fake.prisma as never, {
        referredClientId: fake.clients[1]!.id,
        referredClientReferenceId: fake.clientReferences[1]!.id,
        actorUserId,
      }),
    ).resolves.toBeNull();
    expect(fake.referrals).toHaveLength(0);
  });

  it('creates one pending referral for manual or waitlist client creation', async () => {
    const fake = createReferralPrisma();
    const service = new ReferralsService(fake.prisma as never);

    const referral = await service.createPending(fake.prisma as never, {
      referredClientId: fake.clients[1]!.id,
      referredClientReferenceId: fake.clientReferences[1]!.id,
      referrerClientId: fake.clients[0]!.id,
      actorUserId,
    });

    expect(referral).toMatchObject({
      referredClientId: fake.clients[1]!.id,
      referrerClientId: fake.clients[0]!.id,
      status: 'PENDING',
      rewardType: 'FREE_MONTH',
    });
    expect(fake.events.map((event) => event.type)).toEqual([
      'REFERRAL_CREATED',
      'REFERRAL_CREATED',
    ]);
    expect(fake.history).toHaveLength(1);
    expect(fake.history[0]).toMatchObject({ action: 'CREATED' });
  });

  it('creates a manual referral pending when there is no eligible initial payment', async () => {
    const fake = createReferralPrisma();
    const service = new ReferralsService(fake.prisma as never);

    const referral = await service.createManual(
      {
        referredClientId: fake.clients[1]!.id,
        referredClientReferenceId: fake.clientReferences[1]!.id,
        referrerClientId: fake.clients[0]!.id,
        rewardType: 'FREE_MONTH',
      },
      actorUserId,
    );

    expect(referral).toMatchObject({ origin: 'MANUAL', status: 'PENDING' });
    expect(fake.history.map((entry) => entry.action)).toEqual(['CREATED']);
  });

  it.each(['INATIVO', 'CANCELADO'] as const)(
    'rejects a manual referral targeting a %s reference',
    async (status) => {
      const fake = createReferralPrisma();
      const service = new ReferralsService(fake.prisma as never);
      fake.clientReferences[1]!.status = status;

      await expect(
        service.createManual(
          {
            referredClientId: fake.clients[1]!.id,
            referredClientReferenceId: fake.clientReferences[1]!.id,
            referrerClientId: fake.clients[0]!.id,
            rewardType: 'FREE_MONTH',
          },
          actorUserId,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(fake.referrals).toHaveLength(0);
    },
  );

  it('qualifies a manual referral from prior paid initial activation evidence only', async () => {
    const fake = createReferralPrisma();
    const service = new ReferralsService(fake.prisma as never);
    fake.clientReferences[1]!.status = 'ATIVO';
    fake.receivables.push({
      id: 'initial-paid',
      clientId: fake.clients[1]!.id,
      clientReferenceId: fake.clientReferences[1]!.id,
      purpose: 'INITIAL_ACTIVATION',
      status: 'PAGO',
      paidAt: new Date('2026-09-10T00:00:00.000Z'),
      createdAt: new Date('2026-09-01T00:00:00.000Z'),
      clientReference: fake.clientReferences[1]!,
    });

    const referral = await service.createManual(
      {
        referredClientId: fake.clients[1]!.id,
        referredClientReferenceId: fake.clientReferences[1]!.id,
        referrerClientId: fake.clients[0]!.id,
        rewardType: 'FREE_MONTH',
      },
      actorUserId,
    );

    expect(referral).toMatchObject({
      origin: 'MANUAL',
      status: 'QUALIFIED',
      qualificationReceivableId: 'initial-paid',
    });
    expect(fake.history.map((entry) => entry.action)).toEqual(['CREATED', 'QUALIFIED']);
  });

  it('does not qualify a manual referral from a paid renewal', async () => {
    const fake = createReferralPrisma();
    const service = new ReferralsService(fake.prisma as never);
    fake.receivables.push({
      id: 'renewal-paid',
      clientId: fake.clients[1]!.id,
      clientReferenceId: fake.clientReferences[1]!.id,
      purpose: 'RENEWAL',
      status: 'PAGO',
      clientReference: fake.clientReferences[1]!,
    });

    const referral = await service.createManual(
      {
        referredClientId: fake.clients[1]!.id,
        referredClientReferenceId: fake.clientReferences[1]!.id,
        referrerClientId: fake.clients[0]!.id,
        rewardType: 'FREE_MONTH',
      },
      actorUserId,
    );

    expect(referral.status).toBe('PENDING');
  });

  it('edits only pending referrals with optimistic concurrency and before/after history', async () => {
    const fake = createReferralPrisma();
    const service = new ReferralsService(fake.prisma as never);
    const created = await service.createPending(fake.prisma as never, {
      referredClientId: fake.clients[1]!.id,
      referredClientReferenceId: fake.clientReferences[1]!.id,
      referrerClientId: fake.clients[0]!.id,
      actorUserId,
    });
    const originalUpdatedAt = created!.updatedAt.toISOString();

    const updated = await service.update(
      created!.id,
      {
        referrerClientId: fake.clients[2]!.id,
        rewardType: 'CREDIT',
        rewardValue: 30,
        expectedUpdatedAt: originalUpdatedAt,
      },
      actorUserId,
    );

    expect(updated).toMatchObject({
      referredClientId: fake.clients[1]!.id,
      referrerClientId: fake.clients[2]!.id,
      rewardType: 'CREDIT',
      rewardValue: '30',
    });
    expect(fake.history.at(-1)).toMatchObject({ action: 'UPDATED' });

    await expect(
      service.update(
        created!.id,
        {
          referrerClientId: fake.clients[0]!.id,
          rewardType: 'FREE_MONTH',
          expectedUpdatedAt: originalUpdatedAt,
        },
        actorUserId,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it.each(['QUALIFIED', 'REWARDED', 'CANCELED'] as const)(
    'blocks editing when referral status is %s',
    async (status) => {
      const fake = createReferralPrisma();
      const service = new ReferralsService(fake.prisma as never);
      const created = await service.createPending(fake.prisma as never, {
        referredClientId: fake.clients[1]!.id,
        referredClientReferenceId: fake.clientReferences[1]!.id,
        referrerClientId: fake.clients[0]!.id,
      });
      fake.referrals[0]!.status = status;

      await expect(
        service.update(
          created!.id,
          {
            referrerClientId: fake.clients[2]!.id,
            rewardType: 'FREE_MONTH',
            expectedUpdatedAt: created!.updatedAt.toISOString(),
          },
          actorUserId,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
    },
  );

  it('rejects self referral and duplicate referred client', async () => {
    const fake = createReferralPrisma();
    const service = new ReferralsService(fake.prisma as never);

    await expect(
      service.createPending(fake.prisma as never, {
        referredClientId: fake.clients[0]!.id,
        referredClientReferenceId: fake.clientReferences[0]!.id,
        referrerClientId: fake.clients[0]!.id,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    await service.createPending(fake.prisma as never, {
      referredClientId: fake.clients[1]!.id,
      referredClientReferenceId: fake.clientReferences[1]!.id,
      referrerClientId: fake.clients[0]!.id,
    });
    await expect(
      service.createPending(fake.prisma as never, {
        referredClientId: fake.clients[1]!.id,
        referredClientReferenceId: fake.clientReferences[1]!.id,
        referrerClientId: fake.clients[2]!.id,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('qualifies once after initial activation payment replay', async () => {
    const fake = createReferralPrisma();
    const service = new ReferralsService(fake.prisma as never);

    await service.createPending(fake.prisma as never, {
      referredClientId: fake.clients[1]!.id,
      referredClientReferenceId: fake.clientReferences[1]!.id,
      referrerClientId: fake.clients[0]!.id,
    });
    await service.qualifyAfterInitialActivation(
      fake.prisma as never,
      fake.clients[1]!.id,
      fake.clientReferences[1]!.id,
      'receivable-1',
      actorUserId,
    );
    await service.qualifyAfterInitialActivation(
      fake.prisma as never,
      fake.clients[1]!.id,
      fake.clientReferences[1]!.id,
      'receivable-1',
      actorUserId,
    );

    expect(fake.referrals[0]).toMatchObject({ status: 'QUALIFIED' });
    expect(fake.events.filter((event) => event.type === 'REFERRAL_QUALIFIED')).toHaveLength(2);
  });

  it('applies FREE_MONTH once without creating financial side effects', async () => {
    const fake = createReferralPrisma();
    const service = new ReferralsService(fake.prisma as never);

    const created = await service.createPending(fake.prisma as never, {
      referredClientId: fake.clients[1]!.id,
      referredClientReferenceId: fake.clientReferences[1]!.id,
      referrerClientId: fake.clients[0]!.id,
    });
    await service.qualifyAfterInitialActivation(
      fake.prisma as never,
      fake.clients[1]!.id,
      fake.clientReferences[1]!.id,
      'receivable-1',
      actorUserId,
    );

    const applied = await service.applyReward(
      created!.id,
      { clientReferenceId: fake.clientReferences[0]!.id },
      actorUserId,
    );

    expect(applied).toMatchObject({
      status: 'REWARDED',
      appliedPreviousDueDate: '2026-10-10',
      appliedNewDueDate: '2026-11-10',
    });
    expect(fake.clientReferences[0]!.dueDate).toEqual(parseBusinessDate('2026-11-10'));
    expect(fake.clients[0]!.dueDate).toEqual(parseBusinessDate('2026-10-10'));
    expect(fake.renewals).toHaveLength(0);
    expect(fake.receivables).toHaveLength(0);
    expect(fake.transactions).toHaveLength(0);
    await expect(
      service.applyReward(
        created!.id,
        { clientReferenceId: fake.clientReferences[0]!.id },
        actorUserId,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('cancels the bonified pending cycle and ensures the next payable cycle on FREE_MONTH', async () => {
    const fake = createReferralPrisma();
    const cycle = {
      cancelPendingCurrentCycleReceivable: vi.fn().mockResolvedValue({ id: 'old-receivable' }),
      ensureCurrentCycleReceivable: vi.fn().mockResolvedValue({ action: 'created' }),
    };
    const service = new ReferralsService(fake.prisma as never, cycle as never);

    const created = await service.createPending(fake.prisma as never, {
      referredClientId: fake.clients[1]!.id,
      referredClientReferenceId: fake.clientReferences[1]!.id,
      referrerClientId: fake.clients[0]!.id,
    });
    await service.qualifyAfterInitialActivation(
      fake.prisma as never,
      fake.clients[1]!.id,
      fake.clientReferences[1]!.id,
      'receivable-1',
      actorUserId,
    );

    await service.applyReward(
      created!.id,
      { clientReferenceId: fake.clientReferences[0]!.id },
      actorUserId,
    );

    expect(cycle.cancelPendingCurrentCycleReceivable).toHaveBeenCalledWith(
      fake.clientReferences[0]!.id,
      parseBusinessDate('2026-10-10'),
      'Ciclo bonificado por indicacao FREE_MONTH.',
      expect.any(Object),
    );
    expect(cycle.ensureCurrentCycleReceivable).toHaveBeenCalledWith(
      fake.clientReferences[0]!.id,
      expect.any(Object),
    );
    expect(fake.messageDispatchUpdateMany).toHaveBeenCalledWith({
      where: {
        origin: 'BILLING',
        status: { in: ['SCHEDULED', 'FAILED'] },
        OR: [
          { receivableId: 'old-receivable' },
          { items: { some: { receivableId: 'old-receivable' } } },
        ],
      },
      data: {
        status: 'CANCELED',
        errorCode: 'FREE_MONTH_RECEIVABLE_CANCELED',
        errorMessage:
          'Cobranca futura cancelada porque o ciclo foi bonificado por indicacao FREE_MONTH.',
        nextAttemptAt: null,
      },
    });
    expect(fake.renewals).toHaveLength(0);
    expect(fake.transactions).toHaveLength(0);
  });

  it('preserves billing anchor on day 31 and does not reactivate inactive referrer', async () => {
    const fake = createReferralPrisma();
    const service = new ReferralsService(fake.prisma as never);
    fake.clients[2]!.status = 'CANCELADO';

    const created = await service.createPending(fake.prisma as never, {
      referredClientId: fake.clients[1]!.id,
      referredClientReferenceId: fake.clientReferences[1]!.id,
      referrerClientId: fake.clients[2]!.id,
    });
    await service.qualifyAfterInitialActivation(
      fake.prisma as never,
      fake.clients[1]!.id,
      fake.clientReferences[1]!.id,
      'receivable-1',
      actorUserId,
    );

    const applied = await service.applyReward(
      created!.id,
      { clientReferenceId: fake.clientReferences[2]!.id },
      actorUserId,
    );

    expect(applied.appliedPreviousDueDate).toBe('2026-01-31');
    expect(applied.appliedNewDueDate).toBe('2026-02-28');
    expect(fake.clients[2]!.status).toBe('CANCELADO');
  });

  it('cancels pending referral when referred client cancels before payment', async () => {
    const fake = createReferralPrisma();
    const service = new ReferralsService(fake.prisma as never);

    await service.createPending(fake.prisma as never, {
      referredClientId: fake.clients[1]!.id,
      referredClientReferenceId: fake.clientReferences[1]!.id,
      referrerClientId: fake.clients[0]!.id,
    });
    await service.cancelPendingForReferenceBeforePayment(
      fake.prisma as never,
      fake.clients[1]!.id,
      fake.clientReferences[1]!.id,
      'Desistiu antes de pagar.',
      actorUserId,
    );

    expect(fake.referrals[0]).toMatchObject({
      status: 'CANCELED',
      cancellationReason: 'Desistiu antes de pagar.',
    });
    expect(fake.events.some((event) => event.type === 'REFERRAL_CANCELED')).toBe(true);
  });

  it('cancels only the referral for the canceled reference', async () => {
    const fake = createReferralPrisma();
    const service = new ReferralsService(fake.prisma as never);
    const secondReference = {
      ...fake.clientReferences[1]!,
      id: 'ref-joao-second',
      reference: 'JOA-002',
    };
    fake.clientReferences.push(secondReference);

    await service.createPending(fake.prisma as never, {
      referredClientId: fake.clients[1]!.id,
      referredClientReferenceId: fake.clientReferences[1]!.id,
      referrerClientId: fake.clients[0]!.id,
    });
    await service.createPending(fake.prisma as never, {
      referredClientId: fake.clients[1]!.id,
      referredClientReferenceId: secondReference.id,
      referrerClientId: fake.clients[2]!.id,
    });

    await service.cancelPendingForReferenceBeforePayment(
      fake.prisma as never,
      fake.clients[1]!.id,
      fake.clientReferences[1]!.id,
      'Primeira referencia cancelada.',
      actorUserId,
    );

    expect(fake.referrals[0]).toMatchObject({ status: 'CANCELED' });
    expect(fake.referrals[1]).toMatchObject({ status: 'PENDING' });
  });

  it('cancels pending and qualified referrals once with actor, reason and conditional status', async () => {
    const fake = createReferralPrisma();
    const service = new ReferralsService(fake.prisma as never);
    const created = await service.createPending(fake.prisma as never, {
      referredClientId: fake.clients[1]!.id,
      referredClientReferenceId: fake.clientReferences[1]!.id,
      referrerClientId: fake.clients[0]!.id,
      actorUserId,
    });
    await service.qualifyAfterInitialActivation(
      fake.prisma as never,
      fake.clients[1]!.id,
      fake.clientReferences[1]!.id,
      'initial-paid',
      actorUserId,
    );

    const canceled = await service.cancel(
      created!.id,
      { reason: 'Lançamento incorreto.' },
      actorUserId,
    );
    const historyCount = fake.history.length;
    const replay = await service.cancel(
      created!.id,
      { reason: 'Motivo não deve substituir o original.' },
      actorUserId,
    );

    expect(canceled).toMatchObject({
      status: 'CANCELED',
      cancellationReason: 'Lançamento incorreto.',
      canceledByUserId: actorUserId,
    });
    expect(replay.cancellationReason).toBe('Lançamento incorreto.');
    expect(fake.history).toHaveLength(historyCount);
    expect(fake.referralUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: created!.id, status: 'QUALIFIED', deletedAt: null },
      }),
    );
  });

  it('rejects a whitespace-only cancellation reason at the domain boundary', async () => {
    const fake = createReferralPrisma();
    const service = new ReferralsService(fake.prisma as never);

    await expect(
      service.cancel('missing-referral', { reason: '   ' }, actorUserId),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(fake.history).toHaveLength(0);
  });

  it('blocks rewarded cancellation and rejects a lost concurrent reward claim', async () => {
    const fake = createReferralPrisma();
    const service = new ReferralsService(fake.prisma as never);
    const created = await service.createPending(fake.prisma as never, {
      referredClientId: fake.clients[1]!.id,
      referredClientReferenceId: fake.clientReferences[1]!.id,
      referrerClientId: fake.clients[0]!.id,
    });
    await service.qualifyAfterInitialActivation(
      fake.prisma as never,
      fake.clients[1]!.id,
      fake.clientReferences[1]!.id,
      'initial-paid',
      actorUserId,
    );
    fake.referralUpdateMany.mockResolvedValueOnce({ count: 0 });

    await expect(
      service.applyReward(
        created!.id,
        { clientReferenceId: fake.clientReferences[0]!.id },
        actorUserId,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(fake.clientReferences[0]!.dueDate).toEqual(parseBusinessDate('2026-10-10'));

    fake.referrals[0]!.status = 'REWARDED';
    await expect(
      service.cancel(created!.id, { reason: 'Não permitido.' }, actorUserId),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('lists reward references from the referrer independently of client pagination', async () => {
    const fake = createReferralPrisma();
    const service = new ReferralsService(fake.prisma as never);
    const created = await service.createPending(fake.prisma as never, {
      referredClientId: fake.clients[1]!.id,
      referredClientReferenceId: fake.clientReferences[1]!.id,
      referrerClientId: fake.clients[0]!.id,
    });
    await service.qualifyAfterInitialActivation(
      fake.prisma as never,
      fake.clients[1]!.id,
      fake.clientReferences[1]!.id,
      'initial-paid',
      actorUserId,
    );

    await expect(service.rewardOptions(created!.id)).resolves.toMatchObject({
      eligible: true,
      references: [{ id: fake.clientReferences[0]!.id, status: 'ATIVO' }],
    });
  });

  it('soft deletes an unapplied referral and permanently blocks rewarded deletion', async () => {
    const fake = createReferralPrisma();
    const service = new ReferralsService(fake.prisma as never);
    const created = await service.createPending(fake.prisma as never, {
      referredClientId: fake.clients[1]!.id,
      referredClientReferenceId: fake.clientReferences[1]!.id,
      referrerClientId: fake.clients[0]!.id,
    });

    const deleted = await service.delete(
      created!.id,
      {
        reason: 'Cadastro incorreto.',
        expectedUpdatedAt: created!.updatedAt.toISOString(),
      },
      actorUserId,
    );
    expect(deleted).toMatchObject({
      deletionReason: 'Cadastro incorreto.',
      deletedByUserId: actorUserId,
    });
    expect(fake.history.at(-1)).toMatchObject({ action: 'DELETED' });

    fake.referrals[0]!.status = 'REWARDED';
    fake.referrals[0]!.deletedAt = null;
    fake.referrals[0]!.appliedAt = new Date();
    await expect(
      service.delete(
        created!.id,
        {
          reason: 'Não permitido.',
          expectedUpdatedAt: (fake.referrals[0]!.updatedAt as Date).toISOString(),
        },
        actorUserId,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('recreates a deleted qualified referral for the same parties by transferring evidence', async () => {
    const fake = createReferralPrisma();
    const service = new ReferralsService(fake.prisma as never);
    const referredReference = fake.clientReferences[1]!;
    referredReference.status = 'ATIVO';
    fake.receivables.push({
      id: 'initial-transfer',
      clientId: fake.clients[1]!.id,
      clientReferenceId: referredReference.id,
      purpose: 'INITIAL_ACTIVATION',
      status: 'PAGO',
      clientReference: referredReference,
    });

    const first = await service.createManual(
      {
        referredClientId: fake.clients[1]!.id,
        referredClientReferenceId: fake.clientReferences[1]!.id,
        referrerClientId: fake.clients[0]!.id,
        rewardType: 'FREE_MONTH',
      },
      actorUserId,
    );
    await service.delete(
      first.id,
      {
        reason: 'Indicador informado incorretamente.',
        expectedUpdatedAt: first.updatedAt,
      },
      actorUserId,
    );

    const recreated = await service.createManual(
      {
        referredClientId: fake.clients[1]!.id,
        referredClientReferenceId: fake.clientReferences[1]!.id,
        referrerClientId: fake.clients[0]!.id,
        rewardType: 'FREE_MONTH',
      },
      actorUserId,
    );

    expect(recreated).toMatchObject({
      status: 'QUALIFIED',
      qualificationReceivableId: 'initial-transfer',
      supersedesReferralId: first.id,
    });
    expect(fake.referrals.find((item) => item.id === first.id)?.qualificationReceivableId).toBe(
      null,
    );
    expect(
      fake.referrals.filter((item) => item.qualificationReceivableId === 'initial-transfer'),
    ).toHaveLength(1);
  });

  it('rejects qualification transfer to a different referrer', async () => {
    const fake = createReferralPrisma();
    const service = new ReferralsService(fake.prisma as never);
    const referredReference = fake.clientReferences[1]!;
    referredReference.status = 'ATIVO';
    fake.receivables.push({
      id: 'initial-owned-by-first-referrer',
      clientId: fake.clients[1]!.id,
      clientReferenceId: referredReference.id,
      purpose: 'INITIAL_ACTIVATION',
      status: 'PAGO',
      clientReference: referredReference,
    });
    const first = await service.createManual(
      {
        referredClientId: fake.clients[1]!.id,
        referredClientReferenceId: referredReference.id,
        referrerClientId: fake.clients[0]!.id,
        rewardType: 'FREE_MONTH',
      },
      actorUserId,
    );
    await service.delete(
      first.id,
      { reason: 'Arquivamento auditado.', expectedUpdatedAt: first.updatedAt },
      actorUserId,
    );

    await expect(
      service.createManual(
        {
          referredClientId: fake.clients[1]!.id,
          referredClientReferenceId: referredReference.id,
          referrerClientId: fake.clients[2]!.id,
          rewardType: 'FREE_MONTH',
        },
        actorUserId,
      ),
    ).rejects.toThrow('A qualificacao paga pertence a outro indicador');
    expect(
      fake.referrals.filter(
        (item) => item.qualificationReceivableId === 'initial-owned-by-first-referrer',
      ),
    ).toHaveLength(1);
  });

  it('models CREDIT and CUSTOM without automatic financial movement', async () => {
    const fake = createReferralPrisma();
    const service = new ReferralsService(fake.prisma as never);

    const credit = await service.createPending(fake.prisma as never, {
      referredClientId: fake.clients[1]!.id,
      referredClientReferenceId: fake.clientReferences[1]!.id,
      referrerClientId: fake.clients[0]!.id,
      rewardType: 'CREDIT',
      rewardValue: 25,
    });
    await service.qualifyAfterInitialActivation(
      fake.prisma as never,
      fake.clients[1]!.id,
      fake.clientReferences[1]!.id,
      'receivable-1',
      actorUserId,
    );
    await service.applyReward(credit!.id, {}, actorUserId);

    expect(fake.transactions).toHaveLength(0);
    await expect(
      service.createPending(fake.prisma as never, {
        referredClientId: fake.clients[2]!.id,
        referredClientReferenceId: fake.clientReferences[2]!.id,
        referrerClientId: fake.clients[0]!.id,
        rewardType: 'CUSTOM',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('makes referral writes read-only without blocking indirect financial hooks in contingency', async () => {
    const fake = createReferralPrisma();
    (fake.prisma as { $queryRaw: ReturnType<typeof vi.fn> }).$queryRaw.mockResolvedValue([
      { state: 'CONTINGENCY' },
    ]);
    const config = {
      get: (key: string) =>
        key === 'REFERRAL_RUNTIME_MODE' ? 'SCHEMA67_CONTINGENCY_READ_ONLY' : undefined,
    };
    const service = new ReferralsService(fake.prisma as never, undefined, config as never);
    const input = {
      referredClientId: fake.clients[1]!.id,
      referredClientReferenceId: fake.clientReferences[1]!.id,
      referrerClientId: fake.clients[0]!.id,
      rewardType: 'FREE_MONTH' as const,
    };

    await expect(service.createManual(input, actorUserId)).rejects.toMatchObject({
      response: { code: 'REFERRAL_CONTINGENCY_READ_ONLY' },
      status: 503,
    });
    await expect(service.createPending(fake.prisma as never, input)).resolves.toBeNull();
    await expect(
      service.qualifyAfterInitialActivation(
        fake.prisma as never,
        input.referredClientId,
        input.referredClientReferenceId,
        'receivable-1',
        actorUserId,
      ),
    ).resolves.toBeNull();
    await expect(
      service.cancelPendingForReferenceBeforePayment(
        fake.prisma as never,
        input.referredClientId,
        input.referredClientReferenceId,
        'Cancelamento financeiro.',
        actorUserId,
      ),
    ).resolves.toBeNull();
    expect(fake.referrals).toHaveLength(0);
    expect(fake.events).toHaveLength(0);
    expect(fake.contingencyEvents).toHaveLength(3);
    expect(fake.contingencyEvents.map((event) => event.type)).toEqual([
      'CREATE_PENDING',
      'QUALIFY_AFTER_INITIAL_ACTIVATION',
      'CANCEL_BEFORE_PAYMENT',
    ]);
  });
});
