import 'reflect-metadata';
import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it, vi } from 'vitest';
import { ListClientEventsDto } from './dto/list-client-events.dto';
import { CreateClientDto } from './dto/create-client.dto';
import { UpdateClientDto } from './dto/update-client.dto';
import { ClientsService } from './clients.service';
import { parseBusinessDate } from './utils/business-date';

const clients = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    email: 'bruno@example.com',
    name: 'Bruno Silva',
    references: [{ reference: 'bruno1499' }],
    phone: '(44) 99821-2815',
    phoneNormalized: '5544998212815',
    preferredPixProvider: 'FASTPAY',
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    email: 'joao@example.com',
    name: 'Joao Souza',
    references: [{ reference: 'joao2044' }],
    phone: '(44) 99999-1111',
    phoneNormalized: '5544999991111',
    preferredPixProvider: null,
  },
  {
    id: '33333333-3333-4333-8333-333333333333',
    email: 'fastflow@example.com',
    name: 'FastFlow Cliente',
    references: [{ reference: 'fastflow3333' }],
    phone: '(44) 97777-3333',
    phoneNormalized: '5544977773333',
    preferredPixProvider: 'FASTFLOW',
  },
  {
    id: '44444444-4444-4444-8444-444444444444',
    email: 'fastpix@example.com',
    name: 'FastPIX Cliente',
    references: [{ reference: 'fastpix4444' }],
    phone: '(44) 96666-4444',
    phoneNormalized: '5544966664444',
    preferredPixProvider: 'FASTPIX',
  },
];

function optionAt(index: number) {
  const client = clients[index]!;

  return {
    id: client.id,
    email: client.email,
    name: client.name,
    reference: client.references.map((reference) => reference.reference).join(', '),
    phoneNormalized: client.phoneNormalized,
    preferredPixProvider: client.preferredPixProvider,
  };
}

function createService() {
  const prisma = {
    client: {
      findMany: ({ where, take }: Prisma.ClientFindManyArgs) => {
        const terms = (where?.OR ?? [])
          .flatMap((condition) => [
            getContains(condition.name),
            getContains(condition.email),
            getReferenceContains(condition),
            getContains(condition.phone),
            getContains(condition.phoneNormalized),
          ])
          .filter((term): term is string => Boolean(term));

        return Promise.resolve(
          clients
            .filter((client) =>
              terms.some((term) => {
                const normalizedTerm = term.toLowerCase();

                return (
                  client.name.toLowerCase().includes(normalizedTerm) ||
                  client.email.toLowerCase().includes(normalizedTerm) ||
                  client.references.some((reference) =>
                    reference.reference.toLowerCase().includes(normalizedTerm),
                  ) ||
                  client.phone.toLowerCase().includes(normalizedTerm) ||
                  client.phoneNormalized.includes(term)
                );
              }),
            )
            .slice(0, take)
            .map(({ email, id, name, preferredPixProvider, references, phoneNormalized }) => ({
              email,
              id,
              name,
              preferredPixProvider,
              references,
              phoneNormalized,
            })),
        );
      },
    },
  };

  return new ClientsService(prisma as never, {} as never, {} as never, {} as never);
}

function getContains(filter: unknown) {
  if (
    typeof filter === 'object' &&
    filter !== null &&
    'contains' in filter &&
    typeof filter.contains === 'string'
  ) {
    return filter.contains;
  }

  return typeof filter === 'string' ? filter : undefined;
}

function getReferenceContains(condition: Prisma.ClientWhereInput) {
  const referenceFilter = condition.references?.some;

  if (
    typeof referenceFilter === 'object' &&
    referenceFilter !== null &&
    'reference' in referenceFilter
  ) {
    return getContains(referenceFilter.reference);
  }

  return undefined;
}

function manualClientDto(overrides: Partial<Parameters<ClientsService['create']>[0]> = {}) {
  return {
    name: 'Maria Inicial',
    phone: '(44) 99999-3030',
    phoneCountry: 'BR',
    reference: 'MARIA-001',
    planId: 'plan-id',
    recurringValue: 30,
    dueDate: '2026-10-20',
    billingNoticeDays: 0,
    ...overrides,
  };
}

describe('Client optional email DTO validation', () => {
  it('trims a valid email on create before validation', async () => {
    const dto = plainToInstance(CreateClientDto, {
      ...manualClientDto(),
      email: '  maria@example.com  ',
      planId: '11111111-1111-4111-8111-111111111111',
    });

    await expect(validate(dto)).resolves.toHaveLength(0);
    expect(dto.email).toBe('maria@example.com');
  });

  it.each(['', '   '])('normalizes %j to absence on update', async (email) => {
    const dto = plainToInstance(UpdateClientDto, { email });

    await expect(validate(dto)).resolves.toHaveLength(0);
    expect(dto.email).toBeNull();
  });

  it('accepts explicit null as absence on update', async () => {
    const dto = plainToInstance(UpdateClientDto, { email: null });

    await expect(validate(dto)).resolves.toHaveLength(0);
    expect(dto.email).toBeNull();
  });

  it('rejects an invalid non-empty email', async () => {
    const errors = await validate(plainToInstance(UpdateClientDto, { email: 'not-an-email' }));

    expect(errors).not.toHaveLength(0);
    expect(errors[0]?.property).toBe('email');
  });
});

function createClientEventsService() {
  const clientAId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const clientBId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const sharedCreatedAt = new Date('2026-09-19T12:00:00.000Z');
  const olderBase = new Date('2026-09-18T12:00:00.000Z').getTime();
  const clientAEvents = [
    eventRecord({
      clientId: clientAId,
      createdAt: sharedCreatedAt,
      id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
      title: 'Evento empatado menor',
    }),
    eventRecord({
      clientId: clientAId,
      createdAt: sharedCreatedAt,
      id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
      title: 'Evento empatado maior',
    }),
    ...Array.from({ length: 25 }, (_, index) =>
      eventRecord({
        clientId: clientAId,
        createdAt: new Date(olderBase - index * 24 * 60 * 60 * 1000),
        id: `${String(index + 1).padStart(8, '0')}-1111-4111-8111-111111111111`,
        title: `Evento ${index + 1}`,
      }),
    ),
  ];
  const events = [
    ...clientAEvents,
    eventRecord({
      clientId: clientBId,
      createdAt: new Date('2026-09-20T12:00:00.000Z'),
      id: '99999999-9999-4999-8999-999999999999',
      title: 'Evento de outro cliente',
    }),
  ];

  const prisma = {
    client: {
      count: vi.fn(({ where }: Prisma.ClientCountArgs) =>
        Promise.resolve(where?.id === clientAId || where?.id === clientBId ? 1 : 0),
      ),
    },
    clientEvent: {
      findMany: vi.fn(({ where, orderBy, skip, take }: Prisma.ClientEventFindManyArgs) => {
        expect(orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);

        return Promise.resolve(
          events
            .filter((event) => event.clientId === clientEventWhereClientId(where))
            .sort(
              (left, right) =>
                right.createdAt.getTime() - left.createdAt.getTime() ||
                right.id.localeCompare(left.id),
            )
            .slice(skip, Number(skip) + Number(take)),
        );
      }),
      count: vi.fn(({ where }: Prisma.ClientEventCountArgs) =>
        Promise.resolve(
          events.filter((event) => event.clientId === clientEventWhereClientId(where)).length,
        ),
      ),
    },
    $transaction: vi.fn((operations: Array<Promise<unknown>>) => Promise.all(operations)),
  };

  return {
    clientAId,
    clientBId,
    service: new ClientsService(prisma as never, {} as never, {} as never, {} as never),
  };
}

function clientEventWhereClientId(where: Prisma.ClientEventWhereInput | undefined) {
  return typeof where?.clientId === 'string' ? where.clientId : undefined;
}

function eventRecord({
  clientId,
  createdAt,
  id,
  title,
}: {
  clientId: string;
  createdAt: Date;
  id: string;
  title: string;
}) {
  return {
    clientId,
    createdAt,
    createdByUserId: null,
    description: null,
    id,
    metadata: null,
    title,
    type: 'CLIENT_UPDATED' as const,
  };
}

function uniqueConstraintError(target: string[] | string) {
  return new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
    code: 'P2002',
    clientVersion: 'test',
    meta: { target },
  });
}

function validateClientEventsQuery(payload: Record<string, unknown>) {
  return validate(plainToInstance(ListClientEventsDto, payload));
}

function validatePhoneDto<T extends CreateClientDto | UpdateClientDto>(
  type: new () => T,
  payload: Record<string, unknown>,
) {
  return validate(plainToInstance(type, payload));
}

type TestClientReference = {
  id: string;
  clientId: string;
  reference: string;
  planId: string;
  status: 'ATIVO' | 'INATIVO' | 'CANCELADO' | 'PENDENTE_PAGAMENTO';
  plan: {
    id: string;
    name: string;
    durationMonths: number;
    defaultValue: string;
    active: boolean;
  };
};

type TestClientListItem = {
  id: string;
  name: string;
  phone: string;
  phoneNormalized: string;
  email: string | null;
  reference: string;
  planId: string;
  recurringValue: string;
  dueDate: Date;
  billingAnchorDay: number;
  billingNoticeDays: number;
  preferredPixProvider: 'FASTFLOW' | 'FASTPIX' | 'FASTPAY' | null;
  status: 'ATIVO' | 'INATIVO' | 'CANCELADO' | 'PENDENTE_PAGAMENTO';
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
  plan: TestClientReference['plan'];
  references: TestClientReference[];
  renewals: [];
  receivables: [];
  messageDispatches: [];
  statusHistory: [];
  events: [];
  recoveryCampaigns: [];
  referralReceived: null;
  referralsMade: [];
};

const planBasic = {
  id: '11111111-1111-4111-8111-111111111101',
  name: 'Basico',
  durationMonths: 1,
  defaultValue: '49.90',
  active: true,
};

const planPremium = {
  id: '22222222-2222-4222-8222-222222222202',
  name: 'Premium',
  durationMonths: 1,
  defaultValue: '89.90',
  active: true,
};

function clientListReference(
  clientId: string,
  overrides: Partial<TestClientReference> = {},
): TestClientReference {
  const plan = overrides.plan ?? planBasic;

  return {
    id: `${clientId.slice(0, 8)}-${overrides.reference ?? 'ref'}`,
    clientId,
    reference: 'REF-001',
    planId: plan.id,
    recurringValue: '49.90',
    dueDate: new Date('2026-10-20T00:00:00.000Z'),
    billingAnchorDay: 20,
    billingNoticeDays: 0,
    preferredPixProvider: null,
    status: 'ATIVO',
    notes: null,
    inactivatedAt: null,
    inactivationReason: null,
    inactivatedByUserId: null,
    canceledAt: null,
    cancellationReason: null,
    canceledByUserId: null,
    createdAt: new Date('2026-09-01T12:00:00.000Z'),
    updatedAt: new Date('2026-09-01T12:00:00.000Z'),
    plan,
    ...overrides,
  } as TestClientReference;
}

function clientListItem(overrides: Partial<TestClientListItem>): TestClientListItem {
  const id = overrides.id ?? 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const plan = overrides.plan ?? planBasic;
  const references = overrides.references ?? [
    clientListReference(id, { reference: overrides.reference ?? 'REF-001', plan }),
  ];

  return {
    id,
    name: 'Cliente Teste',
    phone: '(44) 99999-0000',
    phoneNormalized: '5544999990000',
    email: null,
    reference: references[0]?.reference ?? 'REF-001',
    planId: plan.id,
    recurringValue: '49.90',
    dueDate: new Date('2026-10-20T00:00:00.000Z'),
    billingAnchorDay: 20,
    billingNoticeDays: 0,
    preferredPixProvider: null,
    status: 'ATIVO',
    notes: null,
    createdAt: new Date('2026-09-01T12:00:00.000Z'),
    updatedAt: new Date('2026-09-01T12:00:00.000Z'),
    plan,
    references,
    renewals: [],
    receivables: [],
    messageDispatches: [],
    statusHistory: [],
    events: [],
    recoveryCampaigns: [],
    referralReceived: null,
    referralsMade: [],
    ...overrides,
  };
}

function createClientListService(seed: TestClientListItem[]) {
  const findMany = vi.fn((args: Prisma.ClientFindManyArgs) => {
    const filtered = seed
      .filter((client) => matchesClientWhere(client, args.where))
      .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());

    return Promise.resolve(filtered.slice(args.skip ?? 0, (args.skip ?? 0) + (args.take ?? 20)));
  });
  const count = vi.fn((args: Prisma.ClientCountArgs) =>
    Promise.resolve(seed.filter((client) => matchesClientWhere(client, args.where)).length),
  );
  const prisma = {
    $transaction: vi.fn((operations: Array<Promise<unknown>>) => Promise.all(operations)),
    client: { findMany, count },
  };

  return {
    service: new ClientsService(prisma as never, {} as never, {} as never, {} as never),
    prisma,
  };
}

function matchesClientWhere(client: TestClientListItem, where: Prisma.ClientWhereInput = {}) {
  if (where.OR?.length && !where.OR.some((condition) => matchesClientWhere(client, condition))) {
    return false;
  }

  if (!matchesContains(client.name, where.name)) {
    return false;
  }

  if (!matchesContains(client.phone, where.phone)) {
    return false;
  }

  if (!matchesContains(client.phoneNormalized, where.phoneNormalized)) {
    return false;
  }

  const referenceFilter = where.references?.some;
  if (
    referenceFilter &&
    !client.references.some((reference) => matchesReference(reference, referenceFilter))
  ) {
    return false;
  }

  return true;
}

function matchesReference(
  reference: TestClientReference,
  filter: Prisma.ClientReferenceWhereInput,
) {
  if (!matchesContains(reference.reference, filter.reference)) {
    return false;
  }

  if (filter.status && reference.status !== filter.status) {
    return false;
  }

  if (filter.planId && reference.planId !== filter.planId) {
    return false;
  }

  return true;
}

function matchesContains(value: string, filter: unknown) {
  const contains = getContains(filter);
  if (!contains) return true;

  return value.toLowerCase().includes(contains.toLowerCase());
}

const searchableClients = [
  clientListItem({
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    name: 'Bruno Silva',
    phone: '(44) 99999-1234',
    phoneNormalized: '5544999991234',
    reference: 'BRUNO-001',
    references: [
      clientListReference('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', {
        reference: 'BRUNO-001',
        plan: planBasic,
      }),
      clientListReference('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', {
        id: 'aaaaaaaa-premium',
        reference: 'BRUNO-ALT',
        plan: planPremium,
      }),
    ],
    createdAt: new Date('2026-09-03T12:00:00.000Z'),
  }),
  clientListItem({
    id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    name: 'Maria Legacy',
    phone: '44 98888-7777',
    phoneNormalized: '5544988887777',
    reference: 'LEGACY-777',
    references: [
      clientListReference('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', {
        reference: 'LEGACY-777',
        plan: planBasic,
      }),
    ],
    createdAt: new Date('2026-09-02T12:00:00.000Z'),
  }),
  clientListItem({
    id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    name: 'Joao Premium',
    phone: '+55 44 97777-6666',
    phoneNormalized: '5544977776666',
    reference: 'JOAO-777',
    references: [
      clientListReference('cccccccc-cccc-4ccc-8ccc-cccccccccccc', {
        reference: 'JOAO-777',
        plan: planPremium,
        status: 'INATIVO',
      }),
    ],
    createdAt: new Date('2026-09-01T12:00:00.000Z'),
  }),
];

describe('ClientsService options', () => {
  it('searches lightweight client options by name', async () => {
    const service = createService();

    await expect(service.options({ search: 'bruno' })).resolves.toEqual([optionAt(0)]);
  });

  it.each([
    ['FASTPAY', 'bruno', 0],
    ['FASTFLOW', 'fastflow', 2],
    ['FASTPIX', 'fastpix', 3],
  ] as const)(
    'returns preferred PIX provider %s in lightweight client options',
    async (_, search, index) => {
      const service = createService();

      await expect(service.options({ search })).resolves.toEqual([optionAt(index)]);
    },
  );

  it('returns preferredPixProvider null for clients without a preference', async () => {
    const service = createService();

    await expect(service.options({ search: 'joao2044' })).resolves.toEqual([optionAt(1)]);
    await expect(service.options({ search: 'joao2044' })).resolves.toEqual([
      expect.objectContaining({ preferredPixProvider: null }),
    ]);
  });

  it('searches lightweight client options by reference', async () => {
    const service = createService();

    await expect(service.options({ search: 'joao2044' })).resolves.toEqual([optionAt(1)]);
  });

  it('searches lightweight client options by formatted phone', async () => {
    const service = createService();

    await expect(service.options({ search: '(44) 99821-2815' })).resolves.toEqual([optionAt(0)]);
  });

  it('searches lightweight client options by old mobile format without the ninth digit', async () => {
    const service = createService();

    await expect(service.options({ search: '(44) 9821-2815' })).resolves.toEqual([optionAt(0)]);
  });

  it('searches lightweight client options by normalized phone', async () => {
    const service = createService();

    await expect(service.options({ search: '5544999991111' })).resolves.toEqual([optionAt(1)]);
  });

  it('searches lightweight client options by email', async () => {
    const service = createService();

    await expect(service.options({ search: 'joao@example.com' })).resolves.toEqual([optionAt(1)]);
  });

  it('returns no options without results or search text', async () => {
    const service = createService();

    await expect(service.options({ search: 'inexistente' })).resolves.toEqual([]);
    await expect(service.options({ search: '' })).resolves.toEqual([]);
  });
});

describe('ClientsService list search', () => {
  it('searches an explicit foreign phone by canonical E.164 and normalized digits', () => {
    const service = new ClientsService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      undefined,
      { get: vi.fn(() => 'true') } as never,
    );

    const where = (
      service as unknown as { buildWhere(query: { search: string }): Prisma.ClientWhereInput }
    ).buildWhere({ search: '+1 (407) 639-0665' });

    expect(where.OR).toContainEqual({ phoneE164: '+14076390665' });
    expect(
      (where.OR ?? []).some(
        (condition) => typeof condition === 'object' && 'phoneNormalized' in condition,
      ),
    ).toBe(true);
  });

  it('finds clients by name', async () => {
    const fake = createClientListService(searchableClients);

    const result = await fake.service.list({ search: 'bruno' });

    expect(result.items.map((client) => client.id)).toEqual([
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    ]);
  });

  it('finds clients by reference', async () => {
    const fake = createClientListService(searchableClients);

    const result = await fake.service.list({ search: 'LEGACY-777' });

    expect(result.items.map((client) => client.id)).toEqual([
      'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    ]);
  });

  it('finds clients by exact normalized phone', async () => {
    const fake = createClientListService(searchableClients);

    const result = await fake.service.list({ search: '5544999991234' });

    expect(result.items.map((client) => client.id)).toEqual([
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    ]);
  });

  it('finds formatted stored phones when searching only digits', async () => {
    const fake = createClientListService(searchableClients);

    const result = await fake.service.list({ search: '44999991234' });

    expect(result.items.map((client) => client.id)).toEqual([
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    ]);
  });

  it('finds clients when searching with a formatted phone', async () => {
    const fake = createClientListService(searchableClients);

    const result = await fake.service.list({ search: '(44) 99999-1234' });

    expect(result.items.map((client) => client.id)).toEqual([
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    ]);
  });

  it('finds clients when searching with an old mobile format without the ninth digit', async () => {
    const fake = createClientListService(searchableClients);

    const result = await fake.service.list({ search: '(44) 9999-1234' });

    expect(result.items.map((client) => client.id)).toEqual([
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    ]);
  });

  it('returns an empty page for unknown phones', async () => {
    const fake = createClientListService(searchableClients);

    const result = await fake.service.list({ search: '44911110000' });

    expect(result.items).toEqual([]);
    expect(result.pagination).toMatchObject({ page: 1, pageSize: 20, total: 0, totalPages: 0 });
  });

  it('does not duplicate clients with multiple matching references', async () => {
    const fake = createClientListService(searchableClients);

    const result = await fake.service.list({ search: 'BRUNO' });

    expect(result.items.map((client) => client.id)).toEqual([
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    ]);
    expect(result.pagination.total).toBe(1);
  });

  it('combines search with status filters', async () => {
    const fake = createClientListService(searchableClients);

    const activeResult = await fake.service.list({ search: '777', status: 'ATIVO' });
    const inactiveResult = await fake.service.list({ search: '777', status: 'INATIVO' });

    expect(activeResult.items.map((client) => client.id)).toEqual([
      'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    ]);
    expect(inactiveResult.items.map((client) => client.id)).toEqual([
      'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    ]);
  });

  it('combines search with plan filters', async () => {
    const fake = createClientListService(searchableClients);

    const result = await fake.service.list({ search: '777', planId: planPremium.id });

    expect(result.items.map((client) => client.id)).toEqual([
      'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    ]);
  });

  it('preserves pagination for searched clients', async () => {
    const fake = createClientListService(searchableClients);

    const result = await fake.service.list({ search: '44', page: 2, pageSize: 1 });

    expect(result.items.map((client) => client.id)).toEqual([
      'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    ]);
    expect(result.pagination).toEqual({ page: 2, pageSize: 1, total: 3, totalPages: 3 });
  });

  it('finds legacy imported clients by normalized phone fragments', async () => {
    const fake = createClientListService(searchableClients);

    const result = await fake.service.list({ search: '988887777' });

    expect(result.items.map((client) => client.id)).toEqual([
      'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    ]);
  });

  it('preserves regular listing when search is empty', async () => {
    const fake = createClientListService(searchableClients);

    const result = await fake.service.list({ page: 1, pageSize: 2 });

    expect(result.items.map((client) => client.id)).toEqual([
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    ]);
    expect(result.pagination).toEqual({ page: 1, pageSize: 2, total: 3, totalPages: 2 });
  });

  it('matches phone searches with or without the Brazil country code', async () => {
    const fake = createClientListService(searchableClients);

    const withCountryCode = await fake.service.list({ search: '5544977776666' });
    const withoutCountryCode = await fake.service.list({ search: '44977776666' });

    expect(withCountryCode.items.map((client) => client.id)).toEqual([
      'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    ]);
    expect(withoutCountryCode.items.map((client) => client.id)).toEqual([
      'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    ]);
  });

  it('finds partial normalized phone fragments with at least four digits', async () => {
    const fake = createClientListService(searchableClients);

    const result = await fake.service.list({ search: '99991234' });

    expect(result.items.map((client) => client.id)).toEqual([
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    ]);
  });
});

describe('ClientsService client events pagination', () => {
  it('paginates client events with total and deterministic id tie-breaker', async () => {
    const fake = createClientEventsService();
    const page1 = await fake.service.listEvents(fake.clientAId, { page: 1, pageSize: 10 });
    const page2 = await fake.service.listEvents(fake.clientAId, { page: 2, pageSize: 10 });
    const page3 = await fake.service.listEvents(fake.clientAId, { page: 3, pageSize: 10 });

    expect(page1.items).toHaveLength(10);
    expect(page2.items).toHaveLength(10);
    expect(page3.items).toHaveLength(7);
    expect(page1.pagination).toEqual({ page: 1, pageSize: 10, total: 27, totalPages: 3 });
    expect(page2.pagination).toEqual({ page: 2, pageSize: 10, total: 27, totalPages: 3 });
    expect(page3.pagination).toEqual({ page: 3, pageSize: 10, total: 27, totalPages: 3 });
    expect(page1.items.map((event) => event.id).slice(0, 2)).toEqual([
      'ffffffff-ffff-4fff-8fff-ffffffffffff',
      'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    ]);
  });

  it('keeps events isolated by client id', async () => {
    const fake = createClientEventsService();

    const result = await fake.service.listEvents(fake.clientAId, { page: 1, pageSize: 50 });

    expect(result.items).toHaveLength(27);
    expect(result.items.every((event) => event.clientId === fake.clientAId)).toBe(true);
    expect(result.items.some((event) => event.clientId === fake.clientBId)).toBe(false);
  });

  it('validates invalid pagination query values', async () => {
    await expect(validateClientEventsQuery({ page: 0 })).resolves.not.toHaveLength(0);
    await expect(validateClientEventsQuery({ pageSize: 0 })).resolves.not.toHaveLength(0);
    await expect(validateClientEventsQuery({ pageSize: 101 })).resolves.not.toHaveLength(0);
  });
});

describe('ClientsService client detail payload', () => {
  it('limits embedded detail events and does not request status history', async () => {
    const createdAt = new Date('2026-09-19T12:00:00.000Z');
    const allEvents = Array.from({ length: 12 }, (_, index) => ({
      id: `event-${String(index + 1).padStart(2, '0')}`,
      clientId: 'client-id',
      type: 'CLIENT_UPDATED',
      title: `Evento ${index + 1}`,
      description: null,
      metadata: null,
      createdByUserId: null,
      createdAt,
    }));
    const statusHistory = [
      {
        id: 'status-history-id',
        clientId: 'client-id',
        clientReferenceId: null,
        previousStatus: 'PENDENTE_PAGAMENTO',
        newStatus: 'ATIVO',
        reason: null,
        changedByUserId: null,
        createdAt,
      },
    ];
    const plan = {
      id: 'plan-id',
      name: 'Mensal',
      durationMonths: 1,
      defaultValue: new Prisma.Decimal('100.00'),
      active: true,
      createdAt: new Date('2026-09-01T00:00:00.000Z'),
      updatedAt: new Date('2026-09-01T00:00:00.000Z'),
    };
    const client = {
      id: 'client-id',
      name: 'Bruno',
      phone: '(44) 99821-2815',
      phoneNormalized: '5544998212815',
      email: null,
      reference: 'LEGACY-001',
      planId: plan.id,
      recurringValue: new Prisma.Decimal('100.00'),
      dueDate: parseBusinessDate('2026-10-10'),
      billingAnchorDay: 10,
      billingNoticeDays: 3,
      preferredPixProvider: null,
      notes: null,
      status: 'ATIVO',
      createdAt: new Date('2026-09-01T00:00:00.000Z'),
      updatedAt: new Date('2026-09-01T00:00:00.000Z'),
      plan,
      references: [],
      renewals: [],
      receivables: [],
      messageDispatches: [],
      recoveryCampaigns: [],
      referralReceived: null,
      referralsMade: [],
    };
    const orderedEvents = () =>
      [...allEvents].sort(
        (left, right) =>
          right.createdAt.getTime() - left.createdAt.getTime() || right.id.localeCompare(left.id),
      );
    const findUnique = vi.fn((args: Prisma.ClientFindUniqueArgs) => {
      const eventsInclude = args.include?.events as { take?: number } | undefined;
      const events = eventsInclude ? orderedEvents().slice(0, eventsInclude.take) : [];
      const clientWithoutReceivables = { ...client };
      delete (clientWithoutReceivables as { receivables?: unknown }).receivables;
      const baseClient =
        args.include && 'receivables' in args.include ? client : clientWithoutReceivables;
      const clientWithRequestedRelations = { ...baseClient };
      if (!args.include || !('messageDispatches' in args.include)) {
        delete (clientWithRequestedRelations as { messageDispatches?: unknown }).messageDispatches;
      }
      const response = {
        ...clientWithRequestedRelations,
        events,
        ...(args.include && 'statusHistory' in args.include ? { statusHistory } : {}),
      };

      return Promise.resolve(response);
    });
    const findManyEvents = vi.fn(({ skip = 0, take = 20 }: Prisma.ClientEventFindManyArgs) =>
      Promise.resolve(orderedEvents().slice(skip, skip + take)),
    );
    const prisma = {
      client: {
        findUnique,
        count: vi.fn().mockResolvedValue(1),
      },
      clientEvent: {
        findMany: findManyEvents,
        count: vi.fn().mockResolvedValue(allEvents.length),
      },
      $transaction: vi.fn((queries: Array<Promise<unknown>>) => Promise.all(queries)),
    };
    const service = new ClientsService(prisma as never, {} as never, {} as never, {} as never);

    const detail = await service.get(client.id);
    const page1 = await service.listEvents(client.id, { page: 1, pageSize: 10 });
    const page2 = await service.listEvents(client.id, { page: 2, pageSize: 10 });

    expect(detail).toMatchObject({
      id: client.id,
      events: [
        { id: 'event-12' },
        { id: 'event-11' },
        { id: 'event-10' },
        { id: 'event-09' },
        { id: 'event-08' },
      ],
    });
    expect('statusHistory' in detail).toBe(false);
    expect('receivables' in detail).toBe(false);
    expect('messageDispatches' in detail).toBe(false);
    expect(page1.items).toHaveLength(10);
    expect(page2.items).toHaveLength(2);
    expect(page1.items[0]?.id).toBe('event-12');
    expect(page2.items.map((event) => event.id)).toEqual(['event-02', 'event-01']);
    expect(findManyEvents).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: 0,
        take: 10,
      }),
    );
    const findUniqueArgs = findUnique.mock.calls[0]?.[0];
    expect(findUniqueArgs?.where).toEqual({ id: client.id });
    expect(findUniqueArgs?.include).toMatchObject({
      events: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 5 },
    });
    expect(findUniqueArgs?.include).not.toHaveProperty('statusHistory');
    expect(findUniqueArgs?.include).not.toHaveProperty('receivables');
    expect(findUniqueArgs?.include).not.toHaveProperty('messageDispatches');
  });
});

describe('ClientsService manual client creation', () => {
  it('publishes country-neutral operational capabilities while keeping finance gated', () => {
    const disabled = createClientCreationService().service.phoneCapabilities();
    const enabled = createClientCreationService(true).service.phoneCapabilities();

    expect(disabled).toMatchObject({
      capabilityModel: 'OPERATION_V1',
      enabled: true,
      internationalWriteEnabled: true,
      internationalClientWriteEnabled: true,
      internationalWhatsAppSendEnabled: false,
      internationalManualTextSendEnabled: false,
      internationalManualMediaEnabled: false,
      internationalManualMediaCountries: [],
      internationalManualVoiceEnabled: false,
      internationalManualVoiceCountries: [],
      internationalMessageActionsEnabled: false,
      internationalManualPixEnabled: false,
      internationalBillingOptInSupported: true,
      internationalBillingSendEnabled: false,
      operationCapabilities: {
        clientPhoneWrite: { enabled: true },
        manualText: { enabled: true },
        messageAction: { enabled: true },
        manualMedia: { enabled: true },
        manualVoice: { enabled: true },
        manualPix: { enabled: false, requiresFinancialAuthorization: true },
        pixButton: { enabled: false, requiresFinancialAuthorization: true },
        autoReply: { enabled: true },
        billing: { enabled: false, requiresFinancialAuthorization: true },
        recovery: { enabled: false, requiresFinancialAuthorization: true },
      },
      defaultCountry: 'BR',
    });
    expect(enabled).toMatchObject({
      enabled: true,
      internationalWriteEnabled: true,
      internationalClientWriteEnabled: true,
      internationalWhatsAppSendEnabled: false,
      internationalManualTextSendEnabled: false,
      internationalMessageActionsEnabled: false,
      internationalManualPixEnabled: false,
      internationalBillingOptInSupported: true,
      internationalBillingSendEnabled: false,
      defaultCountry: 'BR',
    });
    expect(disabled.supportedCountries).toEqual(
      expect.arrayContaining([
        { country: 'BR', callingCode: '55' },
        { country: 'US', callingCode: '1' },
        { country: 'PT', callingCode: '351' },
        { country: 'GB', callingCode: '44' },
      ]),
    );
  });

  it('publishes manual international text independently without broad outbound capabilities', () => {
    expect(
      createClientCreationService(false, false, true).service.phoneCapabilities(),
    ).toMatchObject({
      enabled: true,
      internationalWriteEnabled: true,
      internationalClientWriteEnabled: true,
      internationalWhatsAppSendEnabled: false,
      internationalManualTextSendEnabled: true,
      internationalManualMediaEnabled: false,
      internationalManualMediaCountries: [],
      internationalManualVoiceEnabled: false,
      internationalManualVoiceCountries: [],
      internationalMessageActionsEnabled: false,
      internationalManualPixEnabled: false,
      internationalBillingOptInSupported: true,
      internationalBillingSendEnabled: false,
      defaultCountry: 'BR',
    });
  });

  it('publishes independent global manual capabilities without enabling financial operations', () => {
    expect(
      createClientCreationService(false, false, false, false, false, false, false, '', false, '', {
        text: true,
        actions: true,
        media: true,
        voice: true,
      }).service.phoneCapabilities(),
    ).toMatchObject({
      capabilityModel: 'OPERATION_V1',
      operationCapabilities: {
        manualText: { enabled: true },
        messageAction: { enabled: true },
        manualMedia: { enabled: true },
        manualVoice: { enabled: true },
        manualPix: { enabled: false, requiresFinancialAuthorization: true },
        billing: { enabled: false, requiresFinancialAuthorization: true },
        recovery: { enabled: false, requiresFinancialAuthorization: true },
      },
      internationalManualMediaEnabled: false,
      internationalManualMediaCountries: [],
      internationalManualVoiceEnabled: false,
      internationalManualVoiceCountries: [],
    });
  });

  it('publishes international message actions independently and fail-closed by default', () => {
    expect(
      createClientCreationService(false, false, false, true).service.phoneCapabilities(),
    ).toMatchObject({
      internationalManualTextSendEnabled: false,
      internationalMessageActionsEnabled: true,
      internationalWhatsAppSendEnabled: false,
      internationalBillingSendEnabled: false,
    });
  });

  it('publishes manual media and voice capabilities with independent non-empty allowlists', () => {
    expect(
      createClientCreationService(
        false,
        false,
        false,
        false,
        false,
        false,
        true,
        'US,PT',
        true,
        'US',
      ).service.phoneCapabilities(),
    ).toMatchObject({
      internationalManualTextSendEnabled: false,
      internationalManualMediaEnabled: true,
      internationalManualMediaCountries: ['US', 'PT'],
      internationalManualVoiceEnabled: true,
      internationalManualVoiceCountries: ['US'],
    });

    expect(
      createClientCreationService(
        false,
        false,
        false,
        false,
        false,
        false,
        true,
        '',
        true,
        '',
      ).service.phoneCapabilities(),
    ).toMatchObject({
      internationalManualMediaEnabled: false,
      internationalManualMediaCountries: [],
      internationalManualVoiceEnabled: false,
      internationalManualVoiceCountries: [],
    });
  });

  it('publishes manual international PIX independently and fail-closed by default', () => {
    expect(
      createClientCreationService(false, false, false, false, true).service.phoneCapabilities(),
    ).toMatchObject({
      internationalManualTextSendEnabled: false,
      internationalMessageActionsEnabled: false,
      internationalManualPixEnabled: true,
      internationalWhatsAppSendEnabled: false,
      internationalBillingSendEnabled: false,
    });
  });

  it('publishes international Billing independently from manual PIX and Recovery', () => {
    expect(
      createClientCreationService(
        false,
        false,
        false,
        false,
        false,
        true,
      ).service.phoneCapabilities(),
    ).toMatchObject({
      internationalManualTextSendEnabled: false,
      internationalMessageActionsEnabled: false,
      internationalManualPixEnabled: false,
      internationalBillingOptInSupported: true,
      internationalBillingSendEnabled: true,
    });
  });

  it('publishes DTO support independently from international Billing activation', () => {
    expect(createClientCreationService().service.phoneCapabilities()).toMatchObject({
      internationalBillingOptInSupported: true,
      internationalBillingSendEnabled: false,
    });
  });

  it('accepts an uppercase ISO-shaped phone country at the DTO boundary', async () => {
    await expect(
      validatePhoneDto(UpdateClientDto, {
        phone: '+1 407 639-0665',
        phoneCountry: 'US',
      }),
    ).resolves.toHaveLength(0);
  });

  it.each(['usa', 'us', 'U1'])(
    'rejects malformed phone country %s at the DTO boundary',
    async (phoneCountry) => {
      const errors = await validatePhoneDto(UpdateClientDto, {
        phone: '+1 407 639-0665',
        phoneCountry,
      });
      expect(errors).not.toHaveLength(0);
    },
  );

  it('keeps immediate activation as the default manual creation behavior', async () => {
    const fake = createClientCreationService();

    await fake.service.create(manualClientDto(), 'user-id');

    expect(fake.clients[0]).toMatchObject({ status: 'ATIVO' });
    expect(fake.references[0]).toMatchObject({ status: 'ATIVO' });
    expect(fake.references[0]).toMatchObject({ internationalBillingEnabled: false });
    expect(fake.receivableCycleService.ensureCurrentCycleReceivable).toHaveBeenCalledWith(
      fake.references[0]!.id,
      fake.prisma,
    );
    expect(fake.receivables).toHaveLength(0);
  });

  it('stores a trimmed optional email without changing required client data', async () => {
    const fake = createClientCreationService();

    await fake.service.create(manualClientDto({ email: '  maria@example.com  ' }), 'user-id');

    expect(fake.clients[0]).toMatchObject({
      name: 'Maria Inicial',
      phone: '(44) 99999-3030',
      email: 'maria@example.com',
    });
  });

  it('stores a blank optional email as null', async () => {
    const fake = createClientCreationService();

    await fake.service.create(manualClientDto({ email: '   ' }), 'user-id');

    expect(fake.clients[0]?.email).toBeNull();
  });

  it('creates an initial activation receivable when manual creation waits for payment', async () => {
    const fake = createClientCreationService();

    await fake.service.create(manualClientDto({ generateInitialReceivable: true }), 'user-id');

    expect(fake.clients[0]).toMatchObject({ status: 'ATIVO' });
    expect(fake.references[0]).toMatchObject({ status: 'PENDENTE_PAGAMENTO' });
    expect(fake.receivableCycleService.ensureCurrentCycleReceivable).not.toHaveBeenCalled();
    expect(fake.receivables).toHaveLength(1);
    expect(fake.receivables[0]).toMatchObject({
      clientId: fake.clients[0]!.id,
      clientReferenceId: fake.references[0]!.id,
      purpose: 'INITIAL_ACTIVATION',
      description: 'Cobranca inicial de ativacao - Mensal',
      status: 'PENDENTE',
    });
    expect(fake.receivables[0]!.amount.toString()).toBe('30');
    expect(fake.receivables[0]!.dueDate).toEqual(parseBusinessDate('2026-10-20'));
  });

  it('keeps referral pending when manual creation waits for initial payment', async () => {
    const fake = createClientCreationService();

    await fake.service.create(
      manualClientDto({
        generateInitialReceivable: true,
        referrerClientId: 'referrer-id',
        referralRewardType: 'FREE_MONTH',
      }),
      'user-id',
    );

    expect(fake.referralsService.createPending).toHaveBeenCalledWith(fake.prisma, {
      referredClientId: fake.clients[0]!.id,
      referredClientReferenceId: fake.references[0]!.id,
      referrerClientId: 'referrer-id',
      rewardType: 'FREE_MONTH',
      rewardValue: undefined,
      rewardDescription: undefined,
      actorUserId: 'user-id',
    });
    expect(fake.references[0]).toMatchObject({ status: 'PENDENTE_PAGAMENTO' });
    expect(fake.receivables[0]).toMatchObject({
      purpose: 'INITIAL_ACTIVATION',
      status: 'PENDENTE',
    });
  });

  it('preserves current pending referral behavior without initial activation', async () => {
    const fake = createClientCreationService();

    await fake.service.create(
      manualClientDto({
        referrerClientId: 'referrer-id',
        referralRewardType: 'FREE_MONTH',
      }),
      'user-id',
    );

    expect(fake.references[0]).toMatchObject({ status: 'ATIVO' });
    expect(fake.receivableCycleService.ensureCurrentCycleReceivable).toHaveBeenCalledTimes(1);
    expect(fake.receivables).toHaveLength(0);
    expect(fake.referralsService.createPending).toHaveBeenCalledWith(fake.prisma, {
      referredClientId: fake.clients[0]!.id,
      referredClientReferenceId: fake.references[0]!.id,
      referrerClientId: 'referrer-id',
      rewardType: 'FREE_MONTH',
      rewardValue: undefined,
      rewardDescription: undefined,
      actorUserId: 'user-id',
    });
  });

  it('stores manually created old-format mobile phones with the canonical ninth digit', async () => {
    const fake = createClientCreationService();

    await fake.service.create(manualClientDto({ phone: '+55 (85) 9929-4022' }), 'user-id');

    expect(fake.clients[0]).toMatchObject({
      phone: '+55 (85) 9929-4022',
      phoneNormalized: '5585999294022',
    });
  });

  it('persists an explicit foreign phone independently from legacy feature flags', async () => {
    const fake = createClientCreationService();

    await fake.service.create(
      manualClientDto({ phone: '+1 (407) 639-0665', phoneCountry: 'US' }),
      'user-id',
    );

    expect(fake.clients[0]).toMatchObject({
      phoneNormalized: '14076390665',
      phoneE164: '+14076390665',
    });
    expect(fake.prisma.messageDispatch.create).not.toHaveBeenCalled();
  });

  it('accepts an explicit country independently from legacy feature flags', async () => {
    const fake = createClientCreationService();

    await fake.service.create(
      manualClientDto({ phone: '(11) 99999-1234', phoneCountry: 'BR' }),
      'user-id',
    );

    expect(fake.clients[0]).toMatchObject({ phoneE164: '+5511999991234' });
  });

  it('rejects an ambiguous foreign national number instead of fabricating DDI 55', async () => {
    const fake = createClientCreationService(true);
    const legacyDto = manualClientDto({ phone: '407 639-0665' });
    Reflect.deleteProperty(legacyDto, 'phoneCountry');

    await expect(fake.service.create(legacyDto, 'user-id')).rejects.toThrow(
      'Selecione o pais do telefone',
    );

    expect(fake.clients).toHaveLength(0);
  });

  it('dual-writes a validated Brazilian identity when the feature flag is enabled', async () => {
    const fake = createClientCreationService(true);

    await fake.service.create(
      manualClientDto({ phone: '(11) 99999-1234', phoneCountry: 'BR' }),
      'user-id',
    );

    expect(fake.clients[0]).toMatchObject({
      phone: '(11) 99999-1234',
      phoneNormalized: '5511999991234',
      phoneE164: '+5511999991234',
    });
  });

  it.each([
    ['US', '+1 (407) 639-0665'],
    ['PT', '+351 912 345 678'],
    ['AE', '+971 50 123 4567'],
    ['GB', '+44 20 7946 0958'],
    ['AR', '+54 9 11 2345-6789'],
  ])(
    'persists validated %s identities without requiring a geographic write flag',
    async (country, phone) => {
      const fake = createClientCreationService(true);

      await fake.service.create(manualClientDto({ phone, phoneCountry: country }), 'user-id');

      expect(fake.clients[0]?.phone).toBe(phone);
      expect(String(fake.clients[0]?.phoneE164)).toMatch(/^\+/);
      expect(fake.prisma.messageDispatch.create).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['US', '+1 (407) 639-0665', '14076390665'],
    ['PT', '+351 912 345 678', '351912345678'],
    ['AE', '+971 50 123 4567', '971501234567'],
    ['GB', '+44 20 7946 0958', '442079460958'],
  ])(
    'persists a validated %s identity without fabricating DDI 55 when client writes are enabled',
    async (country, phone, digits) => {
      const fake = createClientCreationService(true, true);

      await fake.service.create(manualClientDto({ phone, phoneCountry: country }), 'user-id');

      expect(fake.clients[0]).toMatchObject({
        phone,
        phoneNormalized: digits,
        phoneE164: `+${digits}`,
      });
      expect(fake.prisma.messageDispatch.create).not.toHaveBeenCalled();
      expect(fake.prisma.paymentIntent.create).not.toHaveBeenCalled();
    },
  );

  it('persists international Billing opt-in only on the client reference', async () => {
    const fake = createClientCreationService(true, true, false, false, false, true);

    await fake.service.create(
      manualClientDto({
        phone: '+1 (407) 639-0665',
        phoneCountry: 'US',
        internationalBillingEnabled: true,
      }),
      'user-id',
    );

    expect(fake.references[0]).toMatchObject({ internationalBillingEnabled: true });
    expect(fake.clients[0]).not.toHaveProperty('internationalBillingEnabled');
    expect(fake.prisma.messageDispatch.create).not.toHaveBeenCalled();
  });

  it('publishes independent safe capabilities when only client writes are enabled', () => {
    expect(createClientCreationService(false, true).service.phoneCapabilities()).toMatchObject({
      enabled: true,
      internationalWriteEnabled: true,
      internationalClientWriteEnabled: true,
      internationalWhatsAppSendEnabled: false,
      internationalBillingSendEnabled: false,
    });
  });

  it('rejects a country that conflicts with an explicit DDI', async () => {
    const fake = createClientCreationService(true);

    await expect(
      fake.service.create(
        manualClientDto({ phone: '+1 (407) 639-0665', phoneCountry: 'BR' }),
        'user-id',
      ),
    ).rejects.toThrow('DDI informado nao corresponde ao pais selecionado');

    expect(fake.clients).toHaveLength(0);
  });

  it('persists a supported preferred PIX provider on manual client creation', async () => {
    const fake = createClientCreationService();

    const created = await fake.service.create(
      manualClientDto({ preferredPixProvider: 'FASTPAY' }),
      'user-id',
    );

    expect(fake.clients[0]).toMatchObject({ preferredPixProvider: 'FASTPAY' });
    expect(created).toMatchObject({ preferredPixProvider: 'FASTPAY' });
  });

  it('persists null when manual client creation uses the system PIX provider default', async () => {
    const fake = createClientCreationService();

    await fake.service.create(manualClientDto({ preferredPixProvider: null }), 'user-id');

    expect(fake.clients[0]).toMatchObject({ preferredPixProvider: null });
  });

  it.each(['MOCK', 'DEPIX'] as const)(
    'rejects %s as a preferred PIX provider for manual client creation',
    async (provider) => {
      const fake = createClientCreationService();

      await expect(
        fake.service.create(manualClientDto({ preferredPixProvider: provider }), 'user-id'),
      ).rejects.toThrow('Provider PIX nao permitido');

      expect(fake.clients).toHaveLength(0);
    },
  );
});

describe('ClientsService manual reference creation', () => {
  it('creates a pending reference with an initial activation receivable', async () => {
    const fake = createClientCreationService();

    const result = await fake.service.createReference(
      'existing-client-id',
      {
        reference: 'NOVA-001',
        planId: 'plan-id',
        recurringValue: 30,
        dueDate: '2026-10-01',
        billingNoticeDays: 0,
        internationalBillingEnabled: true,
        notes: 'Primeira cobranca manual',
      },
      'user-id',
    );

    expect(result).toMatchObject({
      clientId: 'existing-client-id',
      reference: 'NOVA-001',
      status: 'PENDENTE_PAGAMENTO',
      dueDate: '2026-10-01',
      billingNoticeDays: 0,
      internationalBillingEnabled: true,
      notes: 'Primeira cobranca manual',
    });
    expect(fake.receivableCycleService.ensureCurrentCycleReceivable).not.toHaveBeenCalled();
    expect(fake.prisma.messageDispatch.create).not.toHaveBeenCalled();
    expect(fake.prisma.paymentIntent.create).not.toHaveBeenCalled();
    expect(fake.receivables).toHaveLength(1);
    expect(fake.receivables[0]).toMatchObject({
      clientId: 'existing-client-id',
      clientReferenceId: fake.references[0]!.id,
      purpose: 'INITIAL_ACTIVATION',
      description: 'Cobranca inicial de ativacao - Mensal',
      status: 'PENDENTE',
    });
    expect(fake.receivables.some((receivable) => receivable.purpose === 'RENEWAL')).toBe(false);
    expect(fake.receivables[0]!.amount.toString()).toBe('30');
    expect(fake.receivables[0]!.dueDate).toEqual(parseBusinessDate('2026-10-01'));
    expect(fake.events[0]).toMatchObject({
      clientId: 'existing-client-id',
      type: 'CLIENT_UPDATED',
      title: 'Referencia NOVA-001 adicionada aguardando pagamento.',
      metadata: {
        clientReferenceId: fake.references[0]!.id,
        reference: 'NOVA-001',
        referenceStatus: 'PENDENTE_PAGAMENTO',
        initialReceivablePurpose: 'INITIAL_ACTIVATION',
      },
    });
    expect(fake.referralsService.createPending).not.toHaveBeenCalled();
  });

  it('creates the reference, activation receivable and targeted referral in one transaction', async () => {
    const fake = createClientCreationService();

    await fake.service.createReference(
      'existing-client-id',
      {
        reference: 'IND-001',
        planId: 'plan-id',
        recurringValue: 30,
        dueDate: '2026-10-01',
        billingNoticeDays: 3,
        referrerClientId: 'referrer-id',
        referralRewardType: 'FREE_MONTH',
      },
      'user-id',
    );

    expect(fake.referralsService.createPending).toHaveBeenCalledWith(fake.prisma, {
      referredClientId: 'existing-client-id',
      referredClientReferenceId: fake.references[0]!.id,
      referrerClientId: 'referrer-id',
      rewardType: 'FREE_MONTH',
      rewardValue: undefined,
      rewardDescription: undefined,
      origin: 'MANUAL',
      actorUserId: 'user-id',
    });
    expect(fake.receivables[0]).toMatchObject({
      clientReferenceId: fake.references[0]!.id,
      purpose: 'INITIAL_ACTIVATION',
    });
  });

  it('creates an operational reference without a receivable when financial authorization is absent', async () => {
    const fake = createClientCreationService();
    fake.receivableCycleService.canMaterializeReceivable.mockResolvedValueOnce(false);

    const result = await fake.service.createReference(
      'existing-client-id',
      {
        reference: 'GLOBAL-NO-OPT-IN',
        planId: 'plan-id',
        recurringValue: 30,
        dueDate: '2026-10-01',
        billingNoticeDays: 3,
        internationalBillingEnabled: false,
      },
      'user-id',
    );

    expect(result).toMatchObject({
      reference: 'GLOBAL-NO-OPT-IN',
      status: 'ATIVO',
      internationalBillingEnabled: false,
    });
    expect(fake.receivables).toHaveLength(0);
    expect(fake.prisma.paymentIntent.create).not.toHaveBeenCalled();
    expect(fake.prisma.messageDispatch.create).not.toHaveBeenCalled();
  });

  it('rejects referral reward data without a referrer before opening a transaction', async () => {
    const fake = createClientCreationService();

    await expect(
      fake.service.createReference(
        'existing-client-id',
        {
          reference: 'IND-002',
          planId: 'plan-id',
          recurringValue: 30,
          dueDate: '2026-10-01',
          billingNoticeDays: 3,
          referralRewardType: 'FREE_MONTH',
        },
        'user-id',
      ),
    ).rejects.toThrow('Cliente indicador obrigatorio');

    expect(fake.prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('ClientsService legacy client updates', () => {
  it('updates personal fields for a client with one reference without changing the reference', async () => {
    const fake = createClientUpdateService({ references: [clientReference()] });

    await fake.service.update(
      fake.client.id,
      { name: 'Bruno Atualizado', email: 'bruno@example.com' },
      'user-id',
    );

    expect(fake.client).toMatchObject({
      name: 'Bruno Atualizado',
      email: 'bruno@example.com',
      reference: 'LEGACY-001',
      planId: 'plan-id',
    });
    expect(fake.references[0]).toMatchObject({
      reference: 'REF-001',
      planId: 'plan-id',
      dueDate: parseBusinessDate('2026-10-10'),
    });
    expect(fake.prisma.clientReference.update).not.toHaveBeenCalled();
    expect(fake.prisma.clientReference.findFirst).not.toHaveBeenCalled();
  });

  it('clears an existing email when update receives null', async () => {
    const fake = createClientUpdateService({ references: [clientReference()] });
    fake.client.email = 'bruno@example.com';

    await fake.service.update(fake.client.id, { email: null }, 'user-id');

    expect(fake.client.email).toBeNull();
  });

  it('treats an email containing only spaces as explicit clearing', async () => {
    const fake = createClientUpdateService({ references: [clientReference()] });
    fake.client.email = 'bruno@example.com';

    await fake.service.update(fake.client.id, { email: '   ' }, 'user-id');

    expect(fake.client.email).toBeNull();
  });

  it('preserves the current email when update omits the field', async () => {
    const fake = createClientUpdateService({ references: [clientReference()] });
    fake.client.email = 'bruno@example.com';

    await fake.service.update(fake.client.id, { name: 'Bruno Atualizado' }, 'user-id');

    expect(fake.client.email).toBe('bruno@example.com');
  });

  it('updates client phones from old mobile format to the canonical ninth digit', async () => {
    const fake = createClientUpdateService({ references: [clientReference()] });

    await fake.service.update(fake.client.id, { phone: '+55 (85) 9929-4022' }, 'user-id');

    expect(fake.client).toMatchObject({
      phone: '+55 (85) 9929-4022',
      phoneNormalized: '5585999294022',
    });
    expect(fake.prisma.clientReference.update).not.toHaveBeenCalled();
  });

  it('dual-writes a changed Brazilian phone when the feature flag is enabled', async () => {
    const fake = createClientUpdateService({
      references: [clientReference()],
      phoneInternationalEnabled: true,
    });

    await fake.service.update(
      fake.client.id,
      { phone: '(11) 99999-1234', phoneCountry: 'BR' },
      'user-id',
    );

    expect(fake.client).toMatchObject({
      phone: '(11) 99999-1234',
      phoneNormalized: '5511999991234',
      phoneE164: '+5511999991234',
    });
  });

  it('updates an international phone globally without fabricating a Brazilian identity', async () => {
    const fake = createClientUpdateService({
      references: [clientReference()],
    });

    await fake.service.update(
      fake.client.id,
      { phone: '+351 912 345 678', phoneCountry: 'PT' },
      'user-id',
    );

    expect(fake.client).toMatchObject({
      phone: '+351 912 345 678',
      phoneNormalized: '351912345678',
      phoneE164: '+351912345678',
    });
  });

  it('does not touch phone identities while editing another field', async () => {
    const fake = createClientUpdateService({ references: [clientReference()] });
    fake.client.phoneE164 = '+5511998212815';

    await fake.service.update(fake.client.id, { name: 'Somente nome' }, 'user-id');

    expect(fake.client).toMatchObject({
      name: 'Somente nome',
      phone: '(44) 99821-2815',
      phoneNormalized: '5544998212815',
      phoneE164: '+5511998212815',
    });
  });

  it('updates personal fields for a client with two references without changing any reference', async () => {
    const fake = createClientUpdateService({
      references: [
        clientReference({ id: 'ref-1', reference: 'REF-001' }),
        clientReference({ id: 'ref-2', reference: 'REF-002' }),
      ],
    });

    await fake.service.update(fake.client.id, { name: 'Bruno Dois' }, 'user-id');

    expect(fake.client.name).toBe('Bruno Dois');
    expect(fake.references.map((reference) => reference.reference)).toEqual(['REF-001', 'REF-002']);
    expect(fake.prisma.clientReference.update).not.toHaveBeenCalled();
    expect(fake.prisma.clientReference.findFirst).not.toHaveBeenCalled();
  });

  it('updates the preferred PIX provider without changing references', async () => {
    const fake = createClientUpdateService({ references: [clientReference()] });

    await fake.service.update(fake.client.id, { preferredPixProvider: 'FASTPIX' }, 'user-id');

    expect(fake.client.preferredPixProvider).toBe('FASTPIX');
    expect(fake.prisma.clientReference.update).not.toHaveBeenCalled();
  });

  it('clears the preferred PIX provider when update receives null', async () => {
    const fake = createClientUpdateService({ references: [clientReference()] });
    fake.client.preferredPixProvider = 'FASTPAY';

    await fake.service.update(fake.client.id, { preferredPixProvider: null }, 'user-id');

    expect(fake.client.preferredPixProvider).toBeNull();
  });

  it.each(['MOCK', 'DEPIX'] as const)(
    'rejects %s as a preferred PIX provider on client update',
    async (provider) => {
      const fake = createClientUpdateService({ references: [clientReference()] });

      await expect(
        fake.service.update(fake.client.id, { preferredPixProvider: provider }, 'user-id'),
      ).rejects.toThrow('Provider PIX nao permitido');

      expect(fake.prisma.client.update).not.toHaveBeenCalled();
    },
  );

  it('rejects operational fields on PATCH /clients/:id without touching references', async () => {
    const fake = createClientUpdateService({ references: [clientReference()] });

    await expect(
      fake.service.update(
        fake.client.id,
        { name: 'Bruno', reference: 'REF-999', planId: 'other-plan' } as never,
        'user-id',
      ),
    ).rejects.toThrow('Atualize campos operacionais pela referencia do cliente');

    expect(fake.prisma.client.update).not.toHaveBeenCalled();
    expect(fake.prisma.clientReference.findFirst).not.toHaveBeenCalled();
    expect(fake.prisma.clientReference.update).not.toHaveBeenCalled();
  });

  it('blocks global status changes when the client has multiple references', async () => {
    const fake = createClientUpdateService({
      references: [
        clientReference({ id: 'ref-1', reference: 'REF-001' }),
        clientReference({ id: 'ref-2', reference: 'REF-002' }),
      ],
    });

    await expect(
      fake.service.updateStatus(fake.client.id, { status: 'INATIVO' }, 'user-id'),
    ).rejects.toThrow('Cliente possui multiplas referencias');

    expect(fake.prisma.client.update).not.toHaveBeenCalled();
    expect(fake.prisma.clientReference.update).not.toHaveBeenCalled();
    expect(fake.recoveryService.handleClientStatusChange).not.toHaveBeenCalled();
    expect(fake.recoveryService.handleClientReferenceStatusChange).not.toHaveBeenCalled();
  });

  it('cancels future billing dispatches when a reference cycle changes', async () => {
    const fake = createClientUpdateService({ references: [clientReference()] });

    await fake.service.updateReference('ref-1', { dueDate: '2026-10-20' }, 'user-id');

    expect(fake.receivableCycleService.updatePendingCurrentCycleReceivable).toHaveBeenCalledWith(
      'ref-1',
      parseBusinessDate('2026-10-10'),
      expect.objectContaining({
        dueDate: parseBusinessDate('2026-10-20'),
        amount: new Prisma.Decimal('100.00'),
        planName: 'Mensal',
      }),
      fake.prisma,
    );
    expect(fake.prisma.messageDispatch.updateMany).toHaveBeenCalledWith({
      where: {
        origin: 'BILLING',
        status: { in: ['SCHEDULED', 'FAILED'] },
        OR: [{ clientReferenceId: 'ref-1' }, { items: { some: { clientReferenceId: 'ref-1' } } }],
      },
      data: {
        status: 'CANCELED',
        errorCode: 'CLIENT_REFERENCE_CYCLE_CHANGED',
        errorMessage: 'Cobranca futura cancelada porque o ciclo da referencia foi alterado.',
        nextAttemptAt: null,
      },
    });
  });

  it('cancels only dispatches linked to the reference whose international opt-in is revoked', async () => {
    const fake = createClientUpdateService({
      references: [
        clientReference({ id: 'ref-1', internationalBillingEnabled: true }),
        clientReference({ id: 'ref-2', internationalBillingEnabled: true }),
      ],
    });

    await fake.service.updateReference('ref-1', { internationalBillingEnabled: false }, 'user-id');

    expect(fake.prisma.messageDispatch.updateMany).toHaveBeenCalledWith({
      where: {
        origin: 'BILLING',
        status: { in: ['SCHEDULED', 'FAILED'] },
        OR: [{ clientReferenceId: 'ref-1' }, { items: { some: { clientReferenceId: 'ref-1' } } }],
      },
      data: {
        status: 'CANCELED',
        errorCode: 'INTERNATIONAL_BILLING_OPT_IN_REVOKED',
        errorMessage: 'Cobranca futura cancelada porque a autorizacao internacional foi revogada.',
        nextAttemptAt: null,
      },
    });
    const updateCalls = fake.prisma.messageDispatch.updateMany.mock.calls as unknown as Array<
      [{ where?: { OR?: Array<{ clientReferenceId?: string }> } }]
    >;
    expect(
      updateCalls.some(([input]) =>
        input.where?.OR?.some((condition) => condition.clientReferenceId === 'ref-2'),
      ),
    ).toBe(false);
  });

  it('edits the same reference value with a safe due date change', async () => {
    const fake = createClientUpdateService({
      references: [
        clientReference({
          id: 'ref-1',
          reference: 'bruno55',
          dueDate: parseBusinessDate('2026-10-10'),
        }),
      ],
    });

    const result = await fake.service.updateReference(
      'ref-1',
      { reference: 'bruno55', dueDate: '2026-10-20' },
      'user-id',
    );

    expect(result).toMatchObject({
      id: 'ref-1',
      reference: 'bruno55',
      dueDate: '2026-10-20',
    });
    expect(fake.prisma.clientReference.findFirst).not.toHaveBeenCalled();
    expect(fake.receivableCycleService.updatePendingCurrentCycleReceivable).toHaveBeenCalledWith(
      'ref-1',
      parseBusinessDate('2026-10-10'),
      expect.objectContaining({ dueDate: parseBusinessDate('2026-10-20') }),
      fake.prisma,
    );
  });

  it('keeps reference, notes and billing notice edits independent from cycle reconciliation', async () => {
    const fake = createClientUpdateService({ references: [clientReference()] });

    const result = await fake.service.updateReference(
      'ref-1',
      { reference: 'REF-002', notes: 'Nova observacao', billingNoticeDays: 7 },
      'user-id',
    );

    expect(result).toMatchObject({
      reference: 'REF-002',
      notes: 'Nova observacao',
      billingNoticeDays: 7,
    });
    expect(fake.receivableCycleService.updatePendingCurrentCycleReceivable).not.toHaveBeenCalled();
    expect(fake.receivableCycleService.ensureCurrentCycleReceivable).not.toHaveBeenCalled();
    expect(fake.prisma.messageDispatch.updateMany).not.toHaveBeenCalled();
  });

  it('reconciles a pending cycle when plan and recurring value change safely', async () => {
    const fake = createClientUpdateService({ references: [clientReference()] });

    await fake.service.updateReference(
      'ref-1',
      { planId: 'plan-premium', recurringValue: 150 },
      'user-id',
    );

    expect(fake.plansService.ensureActivePlan).toHaveBeenCalledWith('plan-premium');
    expect(fake.receivableCycleService.updatePendingCurrentCycleReceivable).toHaveBeenCalledWith(
      'ref-1',
      parseBusinessDate('2026-10-10'),
      expect.objectContaining({
        amount: new Prisma.Decimal('150'),
        planName: 'Mensal',
      }),
      fake.prisma,
    );
    expect(fake.prisma.messageDispatch.updateMany).toHaveBeenCalled();
  });

  it('preserves the real duplicate reference protection', async () => {
    const fake = createClientUpdateService({
      references: [
        clientReference({ id: 'ref-1', reference: 'bruno55' }),
        clientReference({ id: 'ref-2', reference: 'outra' }),
      ],
    });
    fake.prisma.clientReference.update.mockRejectedValueOnce(uniqueConstraintError(['reference']));

    await expect(
      fake.service.updateReference('ref-2', { reference: 'bruno55' }, 'user-id'),
    ).rejects.toThrow('Ja existe um cliente com esta referencia.');
  });

  it('maps receivable cycle unique conflicts to a specific financial message', async () => {
    const fake = createClientUpdateService({ references: [clientReference()] });
    fake.receivableCycleService.updatePendingCurrentCycleReceivable.mockRejectedValueOnce(
      uniqueConstraintError('receivables_dueDate_clientReferenceId_purpose_key'),
    );

    await expect(
      fake.service.updateReference('ref-1', { dueDate: '2026-10-20' }, 'user-id'),
    ).rejects.toThrow('Ja existe uma conta a receber para esta referencia neste vencimento.');
  });

  it('keeps paid receivables blocked during cycle adjustment', async () => {
    const fake = createClientUpdateService({ references: [clientReference()] });
    fake.receivableCycleService.updatePendingCurrentCycleReceivable.mockRejectedValueOnce(
      new ConflictException('Conta a receber paga nao pode ter vencimento reescrito.'),
    );

    await expect(
      fake.service.updateReference('ref-1', { dueDate: '2026-10-20' }, 'user-id'),
    ).rejects.toThrow('Conta a receber paga nao pode ter vencimento reescrito.');
  });

  it('keeps canceled receivables blocked during cycle adjustment', async () => {
    const fake = createClientUpdateService({ references: [clientReference()] });
    fake.receivableCycleService.updatePendingCurrentCycleReceivable.mockRejectedValueOnce(
      new ConflictException(
        'Conta a receber cancelada ou historica impede ajuste automatico deste ciclo.',
      ),
    );

    await expect(
      fake.service.updateReference('ref-1', { dueDate: '2026-10-20' }, 'user-id'),
    ).rejects.toThrow(
      'Conta a receber cancelada ou historica impede ajuste automatico deste ciclo.',
    );
  });

  it('blocks the renewal cancellation scenario atomically without recreating history', async () => {
    const currentDueDate = parseBusinessDate('2028-05-16');
    const previousDueDate = parseBusinessDate('2026-10-20');
    const fake = createClientUpdateService({
      references: [
        clientReference({
          id: 'ref-1',
          reference: 'bruno55',
          planId: 'renewed-plan',
          recurringValue: new Prisma.Decimal('180.00'),
          dueDate: currentDueDate,
          billingAnchorDay: 16,
        }),
      ],
    });
    fake.receivableCycleService.updatePendingCurrentCycleReceivable.mockRejectedValueOnce(
      new ConflictException(
        'Conta a receber cancelada ou historica impede ajuste automatico deste ciclo.',
      ),
    );

    await expect(
      fake.service.updateReference(
        'ref-1',
        {
          reference: 'bruno55',
          planId: 'previous-plan',
          recurringValue: 100,
          dueDate: '2026-10-20',
        },
        'user-id',
      ),
    ).rejects.toThrow(
      'Conta a receber cancelada ou historica impede ajuste automatico deste ciclo.',
    );

    expect(fake.references[0]).toMatchObject({
      reference: 'bruno55',
      planId: 'renewed-plan',
      dueDate: currentDueDate,
      billingAnchorDay: 16,
    });
    expect(fake.references[0]?.recurringValue.toString()).toBe('180');
    expect(fake.references[0]?.dueDate).not.toEqual(previousDueDate);
    expect(fake.receivableCycleService.ensureCurrentCycleReceivable).not.toHaveBeenCalled();
    expect(fake.prisma.clientEvent.create).not.toHaveBeenCalled();
    expect(fake.prisma.messageDispatch.updateMany).not.toHaveBeenCalled();
  });
});

describe('ClientsService destructive client removal', () => {
  it('blocks physical reference removal when it is a referral target', async () => {
    const fake = createClientRemovalService();

    await expect(
      fake.service.removeReference('reference-1', { confirmation: 'REMOVER' }),
    ).rejects.toThrow('Referencia vinculada a indicacao nao pode ser removida');

    expect(fake.prisma.clientReference.delete).not.toHaveBeenCalled();
  });

  it('blocks physical client removal when it would erase referral history', async () => {
    const fake = createClientRemovalService({ clientReferralCount: 1 });

    await expect(fake.service.remove('client-id', { confirmation: 'REMOVER' })).rejects.toThrow(
      'Cliente vinculado a indicacao nao pode ser removido',
    );

    expect(fake.prisma.referral.deleteMany).not.toHaveBeenCalled();
    expect(fake.prisma.client.delete).not.toHaveBeenCalled();
  });

  it('reports and blocks physical reference removal with an audited manual charge attempt', async () => {
    const fake = createClientRemovalService({
      referenceReferralCount: 0,
      manualChargeAttemptCount: 1,
    });

    await expect(fake.service.previewRemoveReference('reference-1')).resolves.toMatchObject({
      counts: { manualChargeConversationAttempts: 1 },
    });
    await expect(
      fake.service.removeReference('reference-1', { confirmation: 'REMOVER' }),
    ).rejects.toThrow('cobranca avulsa auditada');
    expect(fake.prisma.receivable.deleteMany).not.toHaveBeenCalled();
  });

  it('reports and blocks physical client removal with an audited manual charge attempt', async () => {
    const fake = createClientRemovalService({ manualChargeAttemptCount: 1 });

    await expect(fake.service.previewRemove('client-id')).resolves.toMatchObject({
      counts: { manualChargeConversationAttempts: 1 },
    });
    await expect(fake.service.remove('client-id', { confirmation: 'REMOVER' })).rejects.toThrow(
      'cobranca avulsa auditada',
    );
    expect(fake.prisma.receivable.deleteMany).not.toHaveBeenCalled();
  });

  it('removes current dependent rows before restricted parents in one transaction', async () => {
    const fake = createClientRemovalService();

    await fake.service.remove('client-id', { confirmation: 'REMOVER' });

    expect(fake.calls).toEqual([
      'paymentWebhookEvent.deleteMany',
      'billingResponse.deleteMany',
      'referral.updateMany',
      'whatsAppInboundMessage.deleteMany',
      'whatsAppPendingContact.deleteMany',
      'messageDispatchItem.deleteMany',
      'messageDispatch.deleteMany',
      'recoveryCampaign.deleteMany',
      'financialTransaction.deleteMany',
      'paymentGroupItem.deleteMany',
      'paymentIntent.deleteMany',
      'paymentGroup.deleteMany',
      'renewalReversal.deleteMany',
      'clientReferenceReactivation.deleteMany',
      'receivable.deleteMany',
      'renewal.deleteMany',
      'clientStatusHistory.deleteMany',
      'clientEvent.deleteMany',
      'clientReference.deleteMany',
      'client.delete',
    ]);
    expect(fake.prisma.paymentIntent.deleteMany).toHaveBeenCalledWith({
      where: {
        OR: [
          { receivableId: { in: ['receivable-1'] } },
          { paymentGroupId: { in: ['payment-group-1'] } },
        ],
      },
    });
    expect(fake.prisma.renewalReversal.deleteMany).toHaveBeenCalledWith({
      where: { OR: [{ clientId: 'client-id' }, { renewalId: { in: ['renewal-1'] } }] },
    });
  });

  it('rolls back the destructive transaction when any delete step fails', async () => {
    const fake = createClientRemovalService({ failAt: 'receivable.deleteMany' });

    await expect(fake.service.remove('client-id', { confirmation: 'REMOVER' })).rejects.toThrow(
      'forced delete failure',
    );

    expect(fake.prisma.client.delete).not.toHaveBeenCalled();
    expect(fake.transactionRolledBack).toBe(true);
  });
});

function createClientCreationService(
  phoneInternationalEnabled = false,
  internationalClientWriteEnabled = false,
  internationalManualTextSendEnabled = false,
  internationalMessageActionsEnabled = false,
  internationalManualPixEnabled = false,
  internationalBillingEnabled = false,
  internationalManualMediaEnabled = false,
  internationalManualMediaCountries = '',
  internationalManualVoiceEnabled = false,
  internationalManualVoiceCountries = '',
  globalManualOperations: {
    text?: boolean;
    actions?: boolean;
    media?: boolean;
    voice?: boolean;
  } = {},
) {
  const plan = {
    id: 'plan-id',
    name: 'Mensal',
    durationMonths: 1,
    defaultValue: new Prisma.Decimal('30.00'),
    active: true,
    createdAt: new Date('2026-09-01T00:00:00.000Z'),
    updatedAt: new Date('2026-09-01T00:00:00.000Z'),
  };
  const clientsCreated: Array<Record<string, unknown> & { id: string; status: string }> = [];
  const references: Array<Record<string, unknown> & { id: string; status: string }> = [];
  const receivables: Array<
    Record<string, unknown> & {
      id: string;
      amount: Prisma.Decimal;
      dueDate: Date;
      purpose: string;
      status: string;
    }
  > = [];
  const events: Array<Record<string, unknown> & { id: string }> = [];
  const prisma = {
    client: {
      count: vi.fn().mockResolvedValue(1),
      create: vi.fn(
        ({ data, include }: { data: Record<string, unknown>; include?: { plan?: boolean } }) => {
          const client = {
            id: 'created-client-id',
            ...data,
            status: typeof data.status === 'string' ? data.status : 'ATIVO',
            createdAt: new Date('2026-09-17T00:00:00.000Z'),
            updatedAt: new Date('2026-09-17T00:00:00.000Z'),
          };
          clientsCreated.push(client);

          return Promise.resolve(include?.plan ? { ...client, plan } : client);
        },
      ),
      findUnique: vi.fn(() => {
        const client = clientsCreated[0];

        if (!client) return Promise.resolve(null);

        return Promise.resolve({
          ...client,
          plan,
          references: references.map((reference) => ({ ...reference, plan })),
          renewals: [],
          receivables: receivables.map((receivable) => ({
            ...receivable,
            paymentIntents: [],
          })),
          messageDispatches: [],
          statusHistory: [],
          events,
          recoveryCampaigns: [],
          referralReceived: null,
          referralsMade: [],
        });
      }),
    },
    clientReference: {
      create: vi.fn(
        ({ data, include }: { data: Record<string, unknown>; include?: { plan?: boolean } }) => {
          const reference = {
            id: 'created-reference-id',
            ...data,
            status: typeof data.status === 'string' ? data.status : 'ATIVO',
            notes: data.notes ?? null,
            createdAt: new Date('2026-09-17T00:00:00.000Z'),
            updatedAt: new Date('2026-09-17T00:00:00.000Z'),
          };
          references.push(reference);

          return Promise.resolve(include?.plan ? { ...reference, plan } : reference);
        },
      ),
      update: vi.fn(
        ({
          where,
          data,
          include,
        }: {
          where: { id: string };
          data: Record<string, unknown>;
          include?: { plan?: boolean };
        }) => {
          const reference = references.find((item) => item.id === where.id);
          if (!reference) throw new Error('Reference not found');
          Object.assign(reference, data);
          return Promise.resolve(include?.plan ? { ...reference, plan } : reference);
        },
      ),
    },
    receivable: {
      create: vi.fn(({ data }: { data: Record<string, unknown> }) => {
        const receivable = {
          id: 'initial-receivable-id',
          ...data,
          amount: new Prisma.Decimal(String(data.amount)),
          dueDate: data.dueDate instanceof Date ? data.dueDate : parseBusinessDate('2026-10-20'),
          purpose: typeof data.purpose === 'string' ? data.purpose : 'RENEWAL',
          status: typeof data.status === 'string' ? data.status : 'PENDENTE',
          paidAt: null,
          canceledAt: null,
          cancelReason: null,
          createdAt: new Date('2026-09-17T00:00:00.000Z'),
          updatedAt: new Date('2026-09-17T00:00:00.000Z'),
        };
        receivables.push(receivable);

        return Promise.resolve(receivable);
      }),
    },
    clientEvent: {
      create: vi.fn(({ data }: { data: Record<string, unknown> }) => {
        events.push({
          id: `event-${events.length + 1}`,
          description: null,
          createdAt: new Date('2026-09-17T00:00:00.000Z'),
          ...data,
        });

        return Promise.resolve(events.at(-1));
      }),
    },
    messageDispatch: {
      create: vi.fn(),
    },
    paymentIntent: {
      create: vi.fn(),
    },
    $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback(prisma)),
  };
  const referralsService = {
    createPending: vi.fn().mockResolvedValue({
      id: 'referral-id',
      status: 'PENDING',
      rewardType: 'FREE_MONTH',
    }),
  };
  const receivableCycleService = {
    canMaterializeReceivable: vi.fn().mockResolvedValue(true),
    ensureCurrentCycleReceivable: vi.fn().mockResolvedValue({ action: 'created' }),
  };
  const service = new ClientsService(
    prisma as never,
    { ensureActivePlan: vi.fn().mockResolvedValue(undefined) } as never,
    {} as never,
    referralsService as never,
    receivableCycleService as never,
    {
      get: vi.fn((key: string) => {
        if (key === 'PHONE_INTERNATIONAL_ENABLED') {
          return phoneInternationalEnabled ? 'true' : undefined;
        }
        if (key === 'PHONE_INTERNATIONAL_CLIENT_WRITE_ENABLED') {
          return internationalClientWriteEnabled ? 'true' : undefined;
        }
        if (key === 'PHONE_INTERNATIONAL_MANUAL_SEND_ENABLED') {
          return internationalManualTextSendEnabled ? 'true' : undefined;
        }
        if (key === 'PHONE_INTERNATIONAL_MESSAGE_ACTIONS_ENABLED') {
          return internationalMessageActionsEnabled ? 'true' : undefined;
        }
        if (key === 'PHONE_INTERNATIONAL_MANUAL_PIX_ENABLED') {
          return internationalManualPixEnabled ? 'true' : undefined;
        }
        if (key === 'PHONE_INTERNATIONAL_BILLING_ENABLED') {
          return internationalBillingEnabled ? 'true' : undefined;
        }
        if (key === 'PHONE_INTERNATIONAL_MANUAL_MEDIA_ENABLED') {
          return internationalManualMediaEnabled ? 'true' : undefined;
        }
        if (key === 'PHONE_INTERNATIONAL_MANUAL_MEDIA_COUNTRIES') {
          return internationalManualMediaCountries || undefined;
        }
        if (key === 'PHONE_INTERNATIONAL_MANUAL_VOICE_ENABLED') {
          return internationalManualVoiceEnabled ? 'true' : undefined;
        }
        if (key === 'PHONE_INTERNATIONAL_MANUAL_VOICE_COUNTRIES') {
          return internationalManualVoiceCountries || undefined;
        }
        if (key === 'PHONE_GLOBAL_MANUAL_TEXT_ENABLED') {
          return globalManualOperations.text ? 'true' : undefined;
        }
        if (key === 'PHONE_GLOBAL_MESSAGE_ACTIONS_ENABLED') {
          return globalManualOperations.actions ? 'true' : undefined;
        }
        if (key === 'PHONE_GLOBAL_MANUAL_MEDIA_ENABLED') {
          return globalManualOperations.media ? 'true' : undefined;
        }
        if (key === 'PHONE_GLOBAL_MANUAL_VOICE_ENABLED') {
          return globalManualOperations.voice ? 'true' : undefined;
        }
        return undefined;
      }),
    } as never,
  );

  return {
    service,
    prisma,
    clients: clientsCreated,
    references,
    receivables,
    events,
    referralsService,
    receivableCycleService,
  };
}

function createClientUpdateService({
  references,
  phoneInternationalEnabled = false,
  internationalClientWriteEnabled = false,
}: {
  references: Array<ReturnType<typeof clientReference>>;
  phoneInternationalEnabled?: boolean;
  internationalClientWriteEnabled?: boolean;
}) {
  const plan = {
    id: 'plan-id',
    name: 'Mensal',
    durationMonths: 1,
    defaultValue: new Prisma.Decimal('100.00'),
    active: true,
    createdAt: new Date('2026-09-01T00:00:00.000Z'),
    updatedAt: new Date('2026-09-01T00:00:00.000Z'),
  };
  const client = {
    id: 'client-id',
    name: 'Bruno',
    phone: '(44) 99821-2815',
    phoneNormalized: '5544998212815',
    phoneE164: null as string | null,
    email: null as string | null,
    reference: 'LEGACY-001',
    planId: plan.id,
    recurringValue: new Prisma.Decimal('100.00'),
    dueDate: parseBusinessDate('2026-10-10'),
    billingAnchorDay: 10,
    billingNoticeDays: 3,
    preferredPixProvider: null as 'FASTFLOW' | 'FASTPAY' | 'FASTPIX' | null,
    notes: null as string | null,
    status: 'ATIVO' as const,
    createdAt: new Date('2026-09-01T00:00:00.000Z'),
    updatedAt: new Date('2026-09-01T00:00:00.000Z'),
    plan,
  };
  const clientWithRelations = () => ({
    ...client,
    references: references.map((reference) => ({ ...reference, plan })),
    renewals: [],
    receivables: [],
    messageDispatches: [],
    statusHistory: [],
    events: [],
    recoveryCampaigns: [],
    referralReceived: null,
    referralsMade: [],
  });
  const clientUpdate = vi.fn(({ data }) => {
    Object.assign(client, data);
    return Promise.resolve(client);
  });
  const prisma = {
    client: {
      count: vi.fn().mockResolvedValue(1),
      update: clientUpdate,
      findUnique: vi.fn().mockImplementation(() => Promise.resolve(clientWithRelations())),
    },
    clientReference: {
      findUnique: vi.fn(({ where }: { where: { id: string } }) => {
        const reference = references.find((item) => item.id === where.id);
        return Promise.resolve(reference ? { ...reference, plan } : null);
      }),
      findFirst: vi.fn(),
      update: vi.fn(
        ({
          where,
          data,
          include,
        }: {
          where: { id: string };
          data: Record<string, unknown>;
          include?: { plan?: boolean };
        }) => {
          const reference = references.find((item) => item.id === where.id);
          if (!reference) throw new Error('Reference not found');
          const normalizedData = { ...data };
          const recurringValue = normalizedData.recurringValue;
          if (
            typeof recurringValue === 'number' ||
            typeof recurringValue === 'string' ||
            recurringValue instanceof Prisma.Decimal
          ) {
            normalizedData.recurringValue = new Prisma.Decimal(recurringValue);
          }
          const planConnectId = (normalizedData.plan as { connect?: { id?: unknown } } | undefined)
            ?.connect?.id;
          if (typeof planConnectId === 'string') {
            normalizedData.planId = planConnectId;
            delete normalizedData.plan;
          }
          Object.assign(reference, normalizedData);
          return Promise.resolve(include?.plan ? { ...reference, plan } : reference);
        },
      ),
      findUniqueOrThrow: vi.fn(({ where }: { where: { id: string } }) => {
        const reference = references.find((item) => item.id === where.id);
        if (!reference) throw new Error('Reference not found');
        return Promise.resolve({ ...reference, plan });
      }),
    },
    clientEvent: {
      create: vi.fn().mockResolvedValue({}),
    },
    messageDispatch: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => {
      const clientSnapshot = { ...client };
      const referencesSnapshot = references.map((reference) => ({ ...reference }));

      try {
        return await callback(prisma);
      } catch (error) {
        Object.assign(client, clientSnapshot);
        references.splice(0, references.length, ...referencesSnapshot);
        throw error;
      }
    }),
  };
  const recoveryService = {
    handleClientStatusChange: vi.fn(),
    handleClientReferenceStatusChange: vi.fn(),
  };
  const receivableCycleService = {
    canMaterializeReceivable: vi.fn().mockResolvedValue(true),
    updatePendingCurrentCycleReceivable: vi.fn().mockResolvedValue({ id: 'receivable-id' }),
    ensureCurrentCycleReceivable: vi.fn().mockResolvedValue({ action: 'kept' }),
  };
  const plansService = { ensureActivePlan: vi.fn().mockResolvedValue(undefined) };
  const service = new ClientsService(
    prisma as never,
    plansService as never,
    recoveryService as never,
    { cancelPendingForClientBeforePayment: vi.fn() } as never,
    receivableCycleService as never,
    {
      get: vi.fn((key: string) => {
        if (key === 'PHONE_INTERNATIONAL_ENABLED') {
          return phoneInternationalEnabled ? 'true' : undefined;
        }
        if (key === 'PHONE_INTERNATIONAL_CLIENT_WRITE_ENABLED') {
          return internationalClientWriteEnabled ? 'true' : undefined;
        }
        return undefined;
      }),
    } as never,
  );

  return {
    service,
    prisma,
    client,
    references,
    plansService,
    recoveryService,
    receivableCycleService,
  };
}

function clientReference(overrides: Partial<ReturnType<typeof baseClientReference>> = {}) {
  return { ...baseClientReference(), ...overrides };
}

function baseClientReference() {
  return {
    id: 'ref-1',
    clientId: 'client-id',
    reference: 'REF-001',
    planId: 'plan-id',
    recurringValue: new Prisma.Decimal('100.00'),
    dueDate: parseBusinessDate('2026-10-10'),
    billingAnchorDay: 10,
    billingNoticeDays: 3,
    internationalBillingEnabled: false,
    status: 'ATIVO' as const,
    notes: null,
    createdAt: new Date('2026-09-01T00:00:00.000Z'),
    updatedAt: new Date('2026-09-01T00:00:00.000Z'),
  };
}

function createClientRemovalService({
  failAt,
  clientReferralCount = 0,
  referenceReferralCount = 1,
  manualChargeAttemptCount = 0,
}: {
  failAt?: string;
  clientReferralCount?: number;
  referenceReferralCount?: number;
  manualChargeAttemptCount?: number;
} = {}) {
  const calls: string[] = [];
  let transactionRolledBack = false;
  const record = (name: string) =>
    vi.fn(() => {
      calls.push(name);
      if (name === failAt) {
        throw new Error('forced delete failure');
      }

      return Promise.resolve({ count: 1 });
    });
  const count = vi.fn().mockResolvedValue(1);
  const prisma = {
    client: {
      findUnique: vi.fn().mockResolvedValue({
        id: 'client-id',
        name: 'Atualiza',
        reference: 'ATUALIZA',
        plan: {},
      }),
      delete: record('client.delete'),
    },
    clientReference: {
      findUnique: vi.fn().mockResolvedValue({
        ...baseClientReference(),
        id: 'reference-1',
        plan: {
          id: 'plan-id',
          name: 'Mensal',
          durationMonths: 1,
          defaultValue: new Prisma.Decimal('100.00'),
          active: true,
          createdAt: new Date('2026-09-01T00:00:00.000Z'),
          updatedAt: new Date('2026-09-01T00:00:00.000Z'),
        },
      }),
      findMany: vi.fn().mockResolvedValue([{ id: 'reference-1' }]),
      count,
      delete: record('clientReference.delete'),
      deleteMany: record('clientReference.deleteMany'),
    },
    receivable: {
      findMany: vi.fn().mockResolvedValue([{ id: 'receivable-1' }]),
      count,
      deleteMany: record('receivable.deleteMany'),
    },
    paymentGroup: {
      findMany: vi.fn().mockResolvedValue([{ id: 'payment-group-1' }]),
      count,
      deleteMany: record('paymentGroup.deleteMany'),
    },
    paymentIntent: {
      findMany: vi.fn().mockResolvedValue([{ id: 'payment-intent-1' }]),
      count,
      deleteMany: record('paymentIntent.deleteMany'),
    },
    renewal: {
      findMany: vi.fn().mockResolvedValue([{ id: 'renewal-1' }]),
      count,
      deleteMany: record('renewal.deleteMany'),
    },
    renewalReversal: {
      count,
      deleteMany: record('renewalReversal.deleteMany'),
    },
    clientReferenceReactivation: {
      count,
      deleteMany: record('clientReferenceReactivation.deleteMany'),
    },
    paymentWebhookEvent: {
      count,
      deleteMany: record('paymentWebhookEvent.deleteMany'),
    },
    paymentGroupItem: {
      count,
      deleteMany: record('paymentGroupItem.deleteMany'),
    },
    messageDispatchItem: {
      count,
      deleteMany: record('messageDispatchItem.deleteMany'),
    },
    recoveryCampaign: {
      findMany: vi.fn().mockResolvedValue([{ id: 'campaign-1' }]),
      count,
      deleteMany: record('recoveryCampaign.deleteMany'),
    },
    recoveryCampaignStep: { count },
    messageDispatch: {
      count,
      deleteMany: record('messageDispatch.deleteMany'),
    },
    billingResponse: {
      count,
      deleteMany: record('billingResponse.deleteMany'),
    },
    financialTransaction: {
      count,
      deleteMany: record('financialTransaction.deleteMany'),
    },
    clientStatusHistory: {
      count,
      deleteMany: record('clientStatusHistory.deleteMany'),
    },
    clientEvent: {
      count,
      deleteMany: record('clientEvent.deleteMany'),
    },
    referral: {
      count: vi.fn(({ where }: { where: Record<string, unknown> }) => {
        if ('referredClientReferenceId' in where) return Promise.resolve(referenceReferralCount);
        if ('referredClientId' in where || 'referrerClientId' in where) {
          return Promise.resolve(clientReferralCount);
        }
        return Promise.resolve(1);
      }),
      deleteMany: record('referral.deleteMany'),
      updateMany: record('referral.updateMany'),
    },
    whatsAppPendingContact: {
      count,
      deleteMany: record('whatsAppPendingContact.deleteMany'),
    },
    whatsAppInboundMessage: {
      count,
      deleteMany: record('whatsAppInboundMessage.deleteMany'),
    },
    manualChargeConversationAttempt: {
      count: vi.fn().mockResolvedValue(manualChargeAttemptCount),
    },
    $transaction: vi.fn(async (input: unknown) => {
      if (Array.isArray(input)) {
        return Promise.all(input);
      }

      try {
        return await (input as (tx: unknown) => Promise<unknown>)(prisma);
      } catch (error) {
        transactionRolledBack = true;
        throw error;
      }
    }),
  };

  return {
    service: new ClientsService(prisma as never, {} as never, {} as never, {} as never),
    prisma,
    calls,
    get transactionRolledBack() {
      return transactionRolledBack;
    },
  };
}
