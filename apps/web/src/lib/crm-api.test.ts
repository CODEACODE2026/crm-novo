import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WhatsAppConversation } from './crm-api';
import {
  ApiError,
  activateLegacyCutover,
  apiFetch,
  applyReferralReward,
  cancelPaymentIntent,
  confirmRenewalReversal,
  createReferenceReactivation,
  createClient,
  createClientReference,
  createManualCharge,
  createReceivablePix,
  createReceivablesPix,
  createReferral,
  createWhatsAppRealtimeEventSource,
  createWhatsAppConversationLabel,
  deleteWhatsAppSavedSticker,
  deleteWhatsAppConversationMessage,
  deleteWhatsAppConversationLabel,
  deleteWhatsAppQuickReply,
  deleteClient,
  formatCurrency,
  formatDate,
  forwardWhatsAppConversationMessage,
  getBillingDispatchSummary,
  getFinancialSummary,
  getReportsIntelligenceFinance,
  getReportsIntelligenceClients,
  getReportsIntelligenceRenewals,
  getPaymentIntentPixCopy,
  getPaymentIntentsSummary,
  getReferralSummary,
  getReportsIntelligenceOverview,
  getReceivable,
  getReceivablesSummary,
  getWhatsAppAttendanceAnalytics,
  getWhatsAppConversation,
  getWhatsAppAutoReply,
  getWhatsAppConversationMessagesAround,
  getWhatsAppSavedStickerMediaBlob,
  getWhatsAppSavedStickerMediaUrl,
  importLegacyClients,
  importLegacyPayments,
  listWhatsAppConversationMessages,
  listWhatsAppConversationLabels,
  listWhatsAppAutoReplies,
  listWhatsAppConversations,
  listWhatsAppConnections,
  listWhatsAppSavedStickers,
  listBillingDispatches,
  listClientOptions,
  listClients,
  listFinancialTransactions,
  listReferrals,
  listReceivables,
  listWhatsAppPendingContacts,
  payReceivable,
  payReceivables,
  previewLegacyClients,
  previewLegacyCutover,
  previewLegacyPayments,
  previewPaymentIntentWhatsAppForConversation,
  previewReceivablePixReplacement,
  previewReceivablePixReplacementRecovery,
  previewRenewalReversal,
  registerPaymentWebhook,
  recoverReceivablePixReplacement,
  replaceReceivablePix,
  replaceReceivablesPix,
  resolveWhatsAppConversation,
  resetUnauthorizedRedirectForTests,
  saveWhatsAppStickerMessage,
  savePaymentProviderCredential,
  searchWhatsAppConversationMessages,
  serializeClientReferencePayload,
  sendWhatsAppConversationMedia,
  sendWhatsAppConversationMessage,
  sendWhatsAppConversationVoice,
  sendPaymentIntentWhatsApp,
  sendWhatsAppSavedSticker,
  startWhatsAppConversation,
  testPaymentProviderCredential,
  markWhatsAppConversationRead,
  updateWhatsAppConversationMessageReaction,
  updateWhatsAppConversationLabel,
  setWhatsAppConversationLabels,
  updateWhatsAppAutoReply,
  updateClient,
  updateMessageTemplate,
} from './crm-api';

function latestJsonBody(fetchMock: ReturnType<typeof vi.fn>, index = 0) {
  const call = fetchMock.mock.calls[index] as
    [RequestInfo | URL, RequestInit | undefined] | undefined;
  const body = call?.[1]?.body;

  expect(typeof body).toBe('string');

  return JSON.parse(body as string) as Record<string, unknown>;
}

describe('CRM UI formatters', () => {
  afterEach(() => {
    resetUnauthorizedRedirectForTests();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('types linked conversation client E.164 as optional and nullable', () => {
    const canonical: WhatsAppConversation['client'] = {
      id: 'client-canonical',
      name: 'Cliente canônico',
      phone: '+351 912 345 678',
      phoneNormalized: '351912345678',
      phoneE164: '+351912345678',
    };
    const legacyMissing: WhatsAppConversation['client'] = {
      id: 'client-legacy-missing',
      name: 'Cliente legado sem campo',
      phone: '(11) 99999-1234',
      phoneNormalized: '5511999991234',
    };
    const legacyNull: WhatsAppConversation['client'] = {
      ...legacyMissing,
      id: 'client-legacy-null',
      phoneE164: null,
    };

    expect(canonical?.phoneE164).toBe('+351912345678');
    expect(legacyMissing?.phoneE164).toBeUndefined();
    expect(legacyNull?.phoneE164).toBeNull();
  });

  it('requests the reports overview with server-owned period filters', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ meta: {} }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const controller = new AbortController();

    await getReportsIntelligenceOverview(
      {
        preset: 'custom',
        startDate: '2026-10-01',
        endDate: '2026-10-31',
      },
      controller.signal,
    );

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining(
        '/reports/intelligence/overview?preset=custom&startDate=2026-10-01&endDate=2026-10-31',
      ),
      expect.objectContaining({ credentials: 'include', signal: controller.signal }),
    );
  });

  it('requests finance intelligence with server-owned period filters', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ meta: {} }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await getReportsIntelligenceFinance({ preset: 'this_year' });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/reports/intelligence/finance?preset=this_year'),
      expect.objectContaining({ credentials: 'include' }),
    );
  });

  it('requests clients intelligence with server-owned period filters', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ meta: {} }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await getReportsIntelligenceClients({ preset: 'last_12_months' });
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/reports/intelligence/clients?preset=last_12_months'),
      expect.objectContaining({ credentials: 'include' }),
    );
  });

  it('requests renewals intelligence with server-owned period filters', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ meta: {} }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await getReportsIntelligenceRenewals({ preset: 'this_year' });
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/reports/intelligence/renewals?preset=this_year'),
      expect.objectContaining({ credentials: 'include' }),
    );
  });

  it('formats business dates without timezone conversion', () => {
    expect(formatDate('2026-10-10')).toBe('10/10/2026');
  });

  it('formats ISO business dates without leaking the time segment', () => {
    expect(formatDate('2026-09-14T00:00:00.000Z')).toBe('14/09/2026');
  });

  it('formats BRL values', () => {
    expect(formatCurrency('50.00')).toContain('50,00');
  });

  it('does not parse an empty successful response as JSON', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));

    await expect(apiFetch('/plans/plan-id', { method: 'DELETE' })).resolves.toBeUndefined();
  });

  it('serializes attendance analytics dates and dimensions without cache reuse', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ summary: { totalAttendances: 7 } })));
    vi.stubGlobal('fetch', fetchMock);

    await getWhatsAppAttendanceAnalytics({
      connectionId: '11111111-1111-4111-8111-111111111111',
      categoryId: '22222222-2222-4222-8222-222222222222',
      status: 'RESOLVED',
      dateFrom: '2026-10-10',
      dateTo: '2026-10-16',
    });

    const call = fetchMock.mock.calls[0] as [string, RequestInit] | undefined;
    const url = new URL(call?.[0] ?? 'http://localhost');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      connectionId: '11111111-1111-4111-8111-111111111111',
      dateFrom: '2026-10-10',
      dateTo: '2026-10-16',
      categoryId: '22222222-2222-4222-8222-222222222222',
      status: 'RESOLVED',
    });
    expect(call?.[1]).toMatchObject({ cache: 'no-store', credentials: 'include' });
  });

  it.each([
    ['Hoje', '2026-10-16', '2026-10-16'],
    ['7 dias', '2026-10-10', '2026-10-16'],
    ['30 dias', '2026-09-17', '2026-10-16'],
    ['Mês atual', '2026-10-01', '2026-10-16'],
    ['Personalizado', '2026-09-02', '2026-09-08'],
  ])('sends the %s analytics range in the request URL', async (_label, dateFrom, dateTo) => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ summary: {} })));
    vi.stubGlobal('fetch', fetchMock);

    await getWhatsAppAttendanceAnalytics({ dateFrom, dateTo });

    const call = fetchMock.mock.calls[0] as [string, RequestInit] | undefined;
    const url = new URL(call?.[0] ?? 'http://localhost');
    expect(url.searchParams.get('dateFrom')).toBe(dateFrom);
    expect(url.searchParams.get('dateTo')).toBe(dateTo);
    expect(call?.[1]?.cache).toBe('no-store');
  });

  it('preserves HTTP status when an error response has no JSON body', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('', { status: 500, statusText: 'Server Error' })),
    );

    await expect(apiFetch('/whatsapp/connection', { method: 'POST' })).rejects.toMatchObject({
      name: 'ApiError',
      message: 'Não foi possível concluir a operação.',
      status: 500,
    } satisfies Partial<ApiError>);
  });

  it('preserves structured API error payloads for recoverable conflicts', async () => {
    const payload = {
      code: 'PENDING_REACTIVATION_EXISTS',
      message: 'Referencia ja possui reativacao pendente.',
      reactivation: {
        id: 'reactivation-1',
        receivable: { id: 'receivable-1', amount: '150.00' },
      },
    };

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(JSON.stringify(payload), { status: 409 })),
    );

    await expect(apiFetch('/client-references/ref-1/reactivations')).rejects.toMatchObject({
      name: 'ApiError',
      message: payload.message,
      status: 409,
      payload,
    } satisfies Partial<ApiError>);
  });

  it('redirects to login when the API returns 401', async () => {
    const assign = vi.fn();
    const values = new Map([
      ['crm:chat-pix-manual-attempt:v2:operator:conversation', '{"attemptId":"opaque"}'],
      ['unrelated', 'preserved'],
    ]);
    const localStorage = {
      get length() {
        return values.size;
      },
      key: (index: number) => [...values.keys()][index] ?? null,
      removeItem: (key: string) => values.delete(key),
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 401 })));
    vi.stubGlobal('window', { localStorage, location: { assign } });

    await expect(apiFetch('/auth/me')).rejects.toMatchObject({
      name: 'ApiError',
      message: 'Não autenticado.',
      status: 401,
    } satisfies Partial<ApiError>);
    expect(assign).toHaveBeenCalledWith('/login');
    expect(values.has('crm:chat-pix-manual-attempt:v2:operator:conversation')).toBe(false);
    expect(values.get('unrelated')).toBe('preserved');
  });

  it('keeps the session when cancel PIX returns a translated provider integration error', async () => {
    const assign = vi.fn();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({ message: 'Credencial do provider invalida ou nao autorizada.' }),
          {
            status: 502,
          },
        ),
      ),
    );
    vi.stubGlobal('window', { location: { assign, pathname: '/dashboard' } });

    await expect(cancelPaymentIntent('intent-1')).rejects.toMatchObject({
      name: 'ApiError',
      message: 'Credencial do provider invalida ou nao autorizada.',
      status: 502,
    } satisfies Partial<ApiError>);
    expect(assign).not.toHaveBeenCalled();
  });

  it('keeps the session when saving a provider credential returns a provider auth error', async () => {
    const assign = vi.fn();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({ message: 'Credencial do provider invalida ou nao autorizada.' }),
          {
            status: 502,
          },
        ),
      ),
    );
    vi.stubGlobal('window', { location: { assign, pathname: '/dashboard' } });

    await expect(
      savePaymentProviderCredential({
        provider: 'FASTFLOW',
        name: 'FastFlow principal',
        token: 'fdpx_test_token_A7F2',
      }),
    ).rejects.toMatchObject({
      name: 'ApiError',
      message: 'Credencial do provider invalida ou nao autorizada.',
      status: 502,
    } satisfies Partial<ApiError>);
    expect(assign).not.toHaveBeenCalled();
  });

  it('keeps the session when testing a provider credential returns a provider auth error', async () => {
    const assign = vi.fn();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({ message: 'Credencial do provider invalida ou nao autorizada.' }),
          {
            status: 502,
          },
        ),
      ),
    );
    vi.stubGlobal('window', { location: { assign, pathname: '/dashboard' } });

    await expect(testPaymentProviderCredential('FASTFLOW')).rejects.toMatchObject({
      name: 'ApiError',
      message: 'Credencial do provider invalida ou nao autorizada.',
      status: 502,
    } satisfies Partial<ApiError>);
    expect(assign).not.toHaveBeenCalled();
  });

  it('posts the PIX WhatsApp send action directly to the payment intent endpoint', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ success: true, destinationMasked: '5544*****9999' }), {
        status: 200,
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await sendPaymentIntentWhatsApp('intent-1');

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/payment-intents/intent-1/send-whatsapp'),
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('previews and sends a PIX to an explicit conversation with an idempotency key', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            conversation: {
              id: '66666666-6666-4666-8666-666666666666',
              displayName: 'Contato terceiro',
              phoneMasked: '5511*****7777',
            },
            holder: { id: 'client-1', name: 'Titular original' },
            receivable: { id: 'receivable-1', description: 'Mensalidade', dueDate: '15/12/2026' },
            paymentIntent: {
              id: 'intent-1',
              amount: '100',
              expiresAt: '2026-12-16T00:00:00.000Z',
              provider: 'FASTFLOW',
              status: 'WAITING_PAYMENT',
            },
            message: { title: 'PIX', body: 'Mensagem PIX', buttonLabel: 'Copiar Chave PIX' },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, destinationMasked: '5511*****7777' }), {
          status: 200,
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    await previewPaymentIntentWhatsAppForConversation(
      'intent-1',
      '66666666-6666-4666-8666-666666666666',
    );
    await sendPaymentIntentWhatsApp('intent-1', {
      conversationId: '66666666-6666-4666-8666-666666666666',
      requestId: '11111111-1111-4111-8111-111111111111',
      additionalMessage: 'Mensagem adicional',
    });

    expect(fetchMock.mock.calls[0]?.[0]).toEqual(
      expect.stringContaining(
        '/payment-intents/intent-1/whatsapp-preview?conversationId=66666666-6666-4666-8666-666666666666',
      ),
    );
    expect(fetchMock.mock.calls[1]?.[0]).toEqual(
      expect.stringContaining('/payment-intents/intent-1/send-whatsapp'),
    );
    expect(latestJsonBody(fetchMock, 1)).toEqual({
      conversationId: '66666666-6666-4666-8666-666666666666',
      requestId: '11111111-1111-4111-8111-111111111111',
      additionalMessage: 'Mensagem adicional',
    });
  });

  it('gets a PIX copy payload by payment intent without mutating it', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          available: true,
          pixCopyPaste: 'pix-copy',
          status: 'WAITING_PAYMENT',
          expiresAt: '2026-10-14T00:00:00.000Z',
          isExpired: false,
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(getPaymentIntentPixCopy('intent-1')).resolves.toMatchObject({
      available: true,
      pixCopyPaste: 'pix-copy',
    });
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/payment-intents/intent-1/pix-copy'),
      expect.objectContaining({ credentials: 'include' }),
    );
  });

  it('posts manual charge creation to the receivables endpoint', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 'receivable-1', purpose: 'MANUAL_CHARGE' }), {
        status: 200,
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await createManualCharge({
      amount: 80,
      categoryId: '550e8400-e29b-41d4-a716-446655440000',
      description: 'Manutenção do equipamento',
      dueDate: '2026-10-10',
      idempotencyKey: 'manual-charge:test-key',
      payerPhone: '(11) 99999-9999',
      payerName: 'João',
      payerType: 'GUEST',
    });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/receivables/manual-charges'),
      expect.objectContaining({ method: 'POST' }),
    );
    expect(latestJsonBody(fetchMock)).toMatchObject({
      amount: 80,
      categoryId: '550e8400-e29b-41d4-a716-446655440000',
      description: 'Manutenção do equipamento',
      dueDate: '2026-10-10',
      idempotencyKey: 'manual-charge:test-key',
      payerPhone: '(11) 99999-9999',
      payerName: 'João',
      payerType: 'GUEST',
    });
  });

  it('posts selected provider when creating an individual receivable PIX', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 'intent-1', provider: 'FASTPAY' }), {
        status: 200,
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await createReceivablePix('receivable-1', 'FASTPAY');

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/receivables/receivable-1/pix'),
      expect.objectContaining({ method: 'POST' }),
    );
    expect(latestJsonBody(fetchMock)).toEqual({ provider: 'FASTPAY' });
  });

  it('posts transient payer email only for the requested individual PIX', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 'intent-1', provider: 'MERCADO_PAGO' }), {
        status: 200,
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await createReceivablePix('receivable-1', 'MERCADO_PAGO', 'cliente@example.com');

    expect(latestJsonBody(fetchMock)).toEqual({
      provider: 'MERCADO_PAGO',
      payerEmail: 'cliente@example.com',
    });
  });

  it('posts selected provider when creating grouped PIX', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 'intent-1', provider: 'FASTPAY' }), {
        status: 200,
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await createReceivablesPix(['receivable-1', 'receivable-2'], 'FASTPAY');

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/receivables/pix'),
      expect.objectContaining({ method: 'POST' }),
    );
    expect(latestJsonBody(fetchMock)).toMatchObject({
      receivableIds: ['receivable-1', 'receivable-2'],
      provider: 'FASTPAY',
    });
  });

  it('omits provider when grouped PIX creation relies on backend default', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 'intent-1', provider: 'FASTFLOW' }), {
        status: 200,
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await createReceivablesPix(['receivable-1']);

    expect(latestJsonBody(fetchMock)).toEqual({ receivableIds: ['receivable-1'] });
  });

  it('posts grouped PIX replacement payload to the explicit replacement endpoint', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 'intent-2', provider: 'FASTPAY' }), {
        status: 200,
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await replaceReceivablesPix({
      receivableIds: ['receivable-1', 'receivable-2'],
      provider: 'FASTPAY',
      expectedCurrentIntentId: 'intent-1',
      idempotencyKey: 'grouped-pix-replace:intent-1:FASTPAY',
      reason: 'Trocar provider',
    });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/receivables/pix/replace'),
      expect.objectContaining({ method: 'POST' }),
    );
    expect(latestJsonBody(fetchMock)).toMatchObject({
      receivableIds: ['receivable-1', 'receivable-2'],
      provider: 'FASTPAY',
      expectedCurrentIntentId: 'intent-1',
      idempotencyKey: 'grouped-pix-replace:intent-1:FASTPAY',
      reason: 'Trocar provider',
    });
  });

  it('posts legacy client preview payload to the read-only import endpoint', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ summary: { total: 0 }, ignoredFields: [], rows: [] }), {
        status: 200,
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await previewLegacyClients({
      schemaVersion: 1,
      source: 'legacy',
      planMapping: { MENSAL: 'plan-1' },
      clients: [],
    });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/legacy-import/clients/preview'),
      expect.objectContaining({ method: 'POST' }),
    );
    expect(latestJsonBody(fetchMock)).toMatchObject({
      schemaVersion: 1,
      source: 'legacy',
      planMapping: { MENSAL: 'plan-1' },
    });
  });

  it('posts legacy client import payload to the guarded import endpoint', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          summary: { requested: 0, imported: 0, skipped: 0, failed: 0 },
          rows: [],
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await importLegacyClients({
      schemaVersion: 1,
      source: 'legacy',
      planMapping: { MENSAL: 'plan-1' },
      clients: [],
    });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/legacy-import/clients/import'),
      expect.objectContaining({ method: 'POST' }),
    );
    expect(latestJsonBody(fetchMock)).toMatchObject({
      schemaVersion: 1,
      source: 'legacy',
      planMapping: { MENSAL: 'plan-1' },
    });
  });

  it('wraps pure legacy payment arrays before posting to the read-only financial preview endpoint', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          summary: {
            total: 0,
            readyPaidHistory: 0,
            unchanged: 0,
            clientNotImported: 0,
            pending: 0,
            unsupported: 0,
            conflict: 0,
            invalid: 0,
          },
          hashFields: [],
          rows: [],
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await previewLegacyPayments([{ id: 11670, client_id: 2352 }]);

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/legacy-import/payments/preview'),
      expect.objectContaining({ method: 'POST' }),
    );
    expect(latestJsonBody(fetchMock)).toMatchObject({
      schemaVersion: 1,
      source: 'legacy',
      payments: [{ id: 11670, client_id: 2352 }],
    });
  });

  it('wraps pure legacy payment arrays before posting to the financial import endpoint', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          summary: { requested: 1, imported: 1, skipped: 0, failed: 0 },
          rows: [],
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await importLegacyPayments([{ id: 11670, client_id: 2352 }]);

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/legacy-import/payments/import'),
      expect.objectContaining({ method: 'POST' }),
    );
    expect(latestJsonBody(fetchMock)).toMatchObject({
      schemaVersion: 1,
      source: 'legacy',
      payments: [{ id: 11670, client_id: 2352 }],
    });
  });

  it('posts cutover preview and controlled activation without frontend authority fields', async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            mode: 'READ_ONLY',
            unit: 'CLIENT_REFERENCE',
            purpose: 'RENEWAL',
            summary: { total: 0 },
            metadata: {
              unique: ['clientReferenceId', 'purpose', 'dueDate'],
              billingSchedulerControlledBy: 'BILLING_SCHEDULER_ENABLED',
              billingSchedulerStatus: 'DISABLED',
              recoverySchedulerControlledBy: 'RECOVERY_SCHEDULER_ENABLED',
              recoverySchedulerStatus: 'DISABLED',
              safety: '',
            },
            rows: [],
          }),
          { status: 200 },
        ),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await previewLegacyCutover();
    await activateLegacyCutover(['reference-edilson']);

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('/legacy-import/cutover/preview'),
      expect.objectContaining({ method: 'POST' }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('/legacy-import/cutover/activate'),
      expect.objectContaining({ method: 'POST' }),
    );
    const activationCall = fetchMock.mock.calls[1] as
      [RequestInfo | URL, RequestInit | undefined] | undefined;
    expect(JSON.parse(activationCall?.[1]?.body as string)).toEqual({
      clientReferenceIds: ['reference-edilson'],
    });
  });

  it('posts exactly the selected Edilson cutover reference id', async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            mode: 'CONTROLLED_ACTIVATION',
            unit: 'CLIENT_REFERENCE',
            purpose: 'RENEWAL',
            summary: {
              requested: 1,
              created: 1,
              unchanged: 0,
              skipped: 0,
              failed: 0,
              warnings: 0,
            },
            rows: [],
          }),
          { status: 200 },
        ),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await activateLegacyCutover(['reference-edilson']);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const activationCall = fetchMock.mock.calls[0] as
      [RequestInfo | URL, RequestInit | undefined] | undefined;
    expect(JSON.parse(activationCall?.[1]?.body as string)).toEqual({
      clientReferenceIds: ['reference-edilson'],
    });
  });

  it('keeps the session when PIX WhatsApp send returns a provider auth boundary error', async () => {
    const assign = vi.fn();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ message: 'Falha de autenticacao com provider WhatsApp.' }), {
          status: 503,
        }),
      ),
    );
    vi.stubGlobal('window', { location: { assign, pathname: '/dashboard' } });

    await expect(sendPaymentIntentWhatsApp('intent-1')).rejects.toMatchObject({
      name: 'ApiError',
      message: 'Falha de autenticacao com provider WhatsApp.',
      status: 503,
    } satisfies Partial<ApiError>);
    expect(assign).not.toHaveBeenCalled();
  });

  it('surfaces the PIX WhatsApp timeout guidance without retrying or logging out', async () => {
    const assign = vi.fn();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            message: 'Nao foi possivel confirmar o envio. Verifique antes de tentar novamente.',
          }),
          { status: 503 },
        ),
      ),
    );
    vi.stubGlobal('window', { location: { assign, pathname: '/dashboard' } });

    await expect(sendPaymentIntentWhatsApp('intent-1')).rejects.toMatchObject({
      name: 'ApiError',
      message: 'Nao foi possivel confirmar o envio. Verifique antes de tentar novamente.',
      status: 503,
    } satisfies Partial<ApiError>);
    expect(assign).not.toHaveBeenCalled();
  });

  it('surfaces the PIX WhatsApp 429 guidance without retrying or logging out', async () => {
    const assign = vi.fn();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            message:
              'Limite temporario de envios do WhatsApp atingido. Aguarde antes de tentar novamente.',
          }),
          { status: 503 },
        ),
      ),
    );
    vi.stubGlobal('window', { location: { assign, pathname: '/dashboard' } });

    await expect(sendPaymentIntentWhatsApp('intent-1')).rejects.toMatchObject({
      name: 'ApiError',
      message:
        'Limite temporario de envios do WhatsApp atingido. Aguarde antes de tentar novamente.',
      status: 503,
    } satisfies Partial<ApiError>);
    expect(assign).not.toHaveBeenCalled();
  });

  it('keeps the session when webhook registration returns a provider auth error', async () => {
    const assign = vi.fn();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({ message: 'Credencial do provider invalida ou nao autorizada.' }),
          {
            status: 502,
          },
        ),
      ),
    );
    vi.stubGlobal('window', { location: { assign, pathname: '/dashboard' } });

    await expect(registerPaymentWebhook('FASTFLOW')).rejects.toMatchObject({
      name: 'ApiError',
      message: 'Credencial do provider invalida ou nao autorizada.',
      status: 502,
    } satisfies Partial<ApiError>);
    expect(assign).not.toHaveBeenCalled();
  });

  it('redirects to login once when parallel API requests return 401', async () => {
    const assign = vi.fn();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 401 })));
    vi.stubGlobal('window', { location: { assign } });

    await Promise.all([
      expect(apiFetch('/dashboard')).rejects.toMatchObject({ status: 401 }),
      expect(apiFetch('/clients')).rejects.toMatchObject({ status: 401 }),
      expect(apiFetch('/finance')).rejects.toMatchObject({ status: 401 }),
    ]);

    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith('/login');
  });

  it('does not redirect again when a 401 happens on the login page', async () => {
    const assign = vi.fn();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 401 })));
    vi.stubGlobal('window', { location: { assign, pathname: '/login' } });

    await expect(apiFetch('/auth/me')).rejects.toMatchObject({
      name: 'ApiError',
      message: 'Não autenticado.',
      status: 401,
    } satisfies Partial<ApiError>);
    expect(assign).not.toHaveBeenCalled();
  });

  it('fetches lightweight client options with trimmed search', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('[]', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await listClientOptions('  bruno  ');

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/clients/options?search=bruno'),
      expect.any(Object),
    );
  });

  it('fetches lightweight client options with an autocomplete limit', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('[]', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await listClientOptions('ana@email.com', { limit: 15 });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/clients/options?search=ana%40email.com&limit=15'),
      expect.any(Object),
    );
  });

  it('posts the unchanged new-client payload contract', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ id: 'client-1' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const payload = {
      name: 'Atualiza',
      phone: '(44) 99999-9999',
      email: 'contato@atualiza.test',
      reference: 'ATUALIZA-001',
      planId: 'plan-1',
      recurringValue: 150,
      dueDate: '2026-10-20',
      billingNoticeDays: 3,
      preferredPixProvider: null,
      generateInitialReceivable: true,
      notes: 'Observação',
      referrerClientId: 'referrer-1',
      referralRewardType: 'FREE_MONTH' as const,
    };

    await createClient(payload);

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/clients'),
      expect.objectContaining({ method: 'POST' }),
    );
    expect(latestJsonBody(fetchMock)).toEqual(payload);
  });

  it('posts client preferred PIX provider updates without enum leakage workarounds', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ id: 'client-1' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await updateClient('client-1', { preferredPixProvider: 'FASTPAY' });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/clients/client-1'),
      expect.objectContaining({ method: 'PATCH' }),
    );
    expect(latestJsonBody(fetchMock)).toEqual({ preferredPixProvider: 'FASTPAY' });
  });

  it('sends client list pagination parameters to the API', async () => {
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            items: [],
            pagination: { page: 2, pageSize: 10, total: 27, totalPages: 3 },
          }),
          {
            status: 200,
          },
        ),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await listClients({ page: 2, pageSize: 10, search: 'ana', status: 'ATIVO' });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/clients?page=2&pageSize=10&search=ana&status=ATIVO'),
      expect.any(Object),
    );
  });

  it('uses the backend renewal reversal preview and execution endpoints', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ reversible: true, blockers: [], warnings: [] }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ idempotentReplay: false }), { status: 200 }),
      );
    vi.stubGlobal('fetch', fetchMock);

    await previewRenewalReversal('reference-1', 'renewal-1');
    await confirmRenewalReversal('reference-1', 'renewal-1', {
      idempotencyKey: 'reversal-key-123',
      reason: 'Ajuste operacional',
    });

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('/client-references/reference-1/renewals/renewal-1/revert/preview'),
      expect.not.objectContaining({ method: 'POST' }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('/client-references/reference-1/renewals/renewal-1/revert'),
      expect.objectContaining({ method: 'POST' }),
    );
    const secondCall = fetchMock.mock.calls[1] as
      [RequestInfo | URL, RequestInit | undefined] | undefined;
    expect(JSON.parse(secondCall?.[1]?.body as string)).toEqual({
      idempotencyKey: 'reversal-key-123',
      reason: 'Ajuste operacional',
    });
  });

  it('posts client reference reactivation to the dedicated reactivation endpoint', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 'reactivation-1', alreadyExisted: false }), {
        status: 200,
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await createReferenceReactivation('reference-1', {
      planId: 'plan-1',
      amount: 120,
      activationDate: '2026-09-30',
      idempotencyKey: 'reactivation-key-123',
    });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/client-references/reference-1/reactivations'),
      expect.objectContaining({ method: 'POST' }),
    );
    expect(latestJsonBody(fetchMock)).toEqual({
      planId: 'plan-1',
      amount: 120,
      activationDate: '2026-09-30',
      idempotencyKey: 'reactivation-key-123',
    });
  });

  it('sends only the destructive confirmation DTO when deleting a client', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 'client-1', removed: true, counts: {} }), {
        status: 200,
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const largePreviewKeptInMemory = {
      target: { id: 'client-1', name: 'Atualiza', reference: 'ATUALIZA' },
      counts: { receivables: 1000 },
      receivables: Array.from({ length: 1000 }, (_, index) => ({
        id: `receivable-${index}`,
        description: 'x'.repeat(100),
      })),
    };

    await deleteClient(largePreviewKeptInMemory.target.id, 'REMOVER');

    const call = fetchMock.mock.calls[0] as [RequestInfo | URL, RequestInit | undefined];
    const requestUrl =
      typeof call[0] === 'string' ? call[0] : call[0] instanceof URL ? call[0].href : call[0].url;
    const body = call[1]?.body;

    expect(requestUrl).toContain('/clients/client-1');
    expect(JSON.parse(body as string)).toEqual({ confirmation: 'REMOVER' });
    expect(new TextEncoder().encode(body as string).byteLength).toBeLessThan(100);
  });

  it('sends finance pagination independently for receivables, entries and expenses', async () => {
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            items: [],
            pagination: { page: 2, pageSize: 10, total: 27, totalPages: 3 },
          }),
          {
            status: 200,
          },
        ),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await listReceivables({
      endDate: '2026-09-30',
      page: 2,
      pageSize: 10,
      search: 'boleto',
      startDate: '2026-09-01',
      status: 'PENDENTE',
    });
    await listFinancialTransactions({
      endDate: '2026-09-30',
      page: 2,
      pageSize: 10,
      startDate: '2026-09-01',
      type: 'ENTRADA',
    });
    await listFinancialTransactions({
      endDate: '2026-09-30',
      page: 3,
      pageSize: 10,
      startDate: '2026-09-01',
      type: 'SAIDA',
    });

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining(
        '/receivables?status=PENDENTE&search=boleto&startDate=2026-09-01&endDate=2026-09-30&page=2&pageSize=10',
      ),
      expect.any(Object),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining(
        '/financial-transactions?type=ENTRADA&startDate=2026-09-01&endDate=2026-09-30&page=2&pageSize=10',
      ),
      expect.any(Object),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      expect.stringContaining(
        '/financial-transactions?type=SAIDA&startDate=2026-09-01&endDate=2026-09-30&page=3&pageSize=10',
      ),
      expect.any(Object),
    );
  });

  it('sends financial period filters to summaries', async () => {
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify({}), {
          status: 200,
        }),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await getFinancialSummary({ startDate: '2026-09-01', endDate: '2026-09-30' });
    await getReceivablesSummary({
      endDate: '2026-09-30',
      search: 'Bruno',
      startDate: '2026-09-01',
    });

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('/finance/summary?startDate=2026-09-01&endDate=2026-09-30'),
      expect.any(Object),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining(
        '/receivables/summary?search=Bruno&startDate=2026-09-01&endDate=2026-09-30',
      ),
      expect.any(Object),
    );
  });

  it('fetches a single receivable by id for URL-restored PIX details', async () => {
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify({ id: 'receivable-id' }), {
          status: 200,
        }),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await getReceivable('receivable-id');

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/receivables/receivable-id'),
      expect.any(Object),
    );
  });

  it('sends operational receivable due date and sort filters', async () => {
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify({ items: [], pagination: {} }), {
          status: 200,
        }),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await listReceivables({
      dueDate: '2026-10-01',
      page: 1,
      pageSize: 20,
      search: 'Cliente',
      sort: 'dueDateAsc',
      status: 'PENDENTE',
    });
    await getReceivablesSummary({ dueDate: '2026-10-01', search: 'Cliente' });

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining(
        '/receivables?status=PENDENTE&search=Cliente&dueDate=2026-10-01&page=1&pageSize=20&sort=dueDateAsc',
      ),
      expect.any(Object),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('/receivables/summary?search=Cliente&dueDate=2026-10-01'),
      expect.any(Object),
    );
  });

  it('sends receivable status to summary when cards must match operational filters', async () => {
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify({}), {
          status: 200,
        }),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await getReceivablesSummary({
      search: 'Cliente',
      status: 'VENCIDO',
    });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/receivables/summary?status=VENCIDO&search=Cliente'),
      expect.any(Object),
    );
  });

  it('sends client finance filters to receivables endpoints', async () => {
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            items: [],
            pagination: { page: 1, pageSize: 10, total: 0, totalPages: 0 },
          }),
          {
            status: 200,
          },
        ),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await listReceivables({
      clientId: '550e8400-e29b-41d4-a716-446655440000',
      clientReferenceId: '550e8400-e29b-41d4-a716-446655440001',
      endDate: '2026-09-30',
      page: 3,
      pageSize: 10,
      startDate: '2026-09-01',
      status: 'VENCIDO',
    });
    await getReceivablesSummary({
      clientId: '550e8400-e29b-41d4-a716-446655440000',
      clientReferenceId: '550e8400-e29b-41d4-a716-446655440001',
      endDate: '2026-09-30',
      startDate: '2026-09-01',
    });

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining(
        '/receivables?clientId=550e8400-e29b-41d4-a716-446655440000&clientReferenceId=550e8400-e29b-41d4-a716-446655440001&status=VENCIDO&startDate=2026-09-01&endDate=2026-09-30&page=3&pageSize=10',
      ),
      expect.any(Object),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining(
        '/receivables/summary?clientId=550e8400-e29b-41d4-a716-446655440000&clientReferenceId=550e8400-e29b-41d4-a716-446655440001&startDate=2026-09-01&endDate=2026-09-30',
      ),
      expect.any(Object),
    );
    expect(String(fetchMock.mock.calls[1]?.[0])).not.toContain('status=');
    expect(String(fetchMock.mock.calls[1]?.[0])).not.toContain('page=');
  });

  it('sends payment intent summary filters by client', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ total: 4 }), {
        status: 200,
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await getPaymentIntentsSummary({ clientId: '550e8400-e29b-41d4-a716-446655440000' });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining(
        '/payment-intents/summary?clientId=550e8400-e29b-41d4-a716-446655440000',
      ),
      expect.any(Object),
    );
  });

  it('uses explicit endpoints for PIX replacement preview and confirmation', async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(() => Promise.resolve(new Response('{}', { status: 200 })));
    vi.stubGlobal('fetch', fetchMock);

    await previewReceivablePixReplacement('receivable-1', { provider: 'FASTPAY' });
    await replaceReceivablePix('receivable-1', {
      provider: 'FASTPAY',
      expectedCurrentIntentId: 'intent-1',
      reason: 'QR expirado',
      idempotencyKey: 'pix-replace:receivable-1:intent-1:FASTPAY',
    });

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('/receivables/receivable-1/pix/replace-preview?provider=FASTPAY'),
      expect.any(Object),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('/receivables/receivable-1/pix/replace'),
      expect.objectContaining({ method: 'POST' }),
    );
    const confirmCall = fetchMock.mock.calls[1] as
      [RequestInfo | URL, RequestInit | undefined] | undefined;
    const confirmBody = confirmCall?.[1]?.body;
    expect(typeof confirmBody).toBe('string');
    expect(JSON.parse(confirmBody as string)).toEqual({
      provider: 'FASTPAY',
      expectedCurrentIntentId: 'intent-1',
      reason: 'QR expirado',
      idempotencyKey: 'pix-replace:receivable-1:intent-1:FASTPAY',
    });
  });

  it('uses explicit endpoints for PIX replacement recovery preview and confirmation', async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(() => Promise.resolve(new Response('{}', { status: 200 })));
    vi.stubGlobal('fetch', fetchMock);

    await previewReceivablePixReplacementRecovery('receivable-1', {
      provider: 'FASTFLOW',
      providerTransactionId: '75739',
    });
    await recoverReceivablePixReplacement('receivable-1', {
      provider: 'FASTFLOW',
      providerTransactionId: '75739',
      expectedCurrentIntentId: 'intent-75148',
      reason: 'Replace órfão',
      idempotencyKey: 'pix-replace-recovery:receivable-1:intent-75148:FASTFLOW:75739',
    });

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining(
        '/receivables/receivable-1/pix/replace-recovery-preview?provider=FASTFLOW&providerTransactionId=75739',
      ),
      expect.any(Object),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('/receivables/receivable-1/pix/replace-recovery'),
      expect.objectContaining({ method: 'POST' }),
    );
    const confirmCall = fetchMock.mock.calls[1] as
      [RequestInfo | URL, RequestInit | undefined] | undefined;
    const confirmBody = confirmCall?.[1]?.body;
    expect(typeof confirmBody).toBe('string');
    expect(JSON.parse(confirmBody as string)).toEqual({
      provider: 'FASTFLOW',
      providerTransactionId: '75739',
      expectedCurrentIntentId: 'intent-75148',
      reason: 'Replace órfão',
      idempotencyKey: 'pix-replace-recovery:receivable-1:intent-75148:FASTFLOW:75739',
    });
  });

  it('sends referrals pagination and summary filters without status in summary', async () => {
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            items: [],
            pagination: { page: 2, pageSize: 10, total: 27, totalPages: 3 },
          }),
          {
            status: 200,
          },
        ),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await listReferrals({
      page: 2,
      pageSize: 10,
      referrerClientId: 'client-bruno',
      search: 'soraia',
      status: 'QUALIFIED',
    });
    await getReferralSummary({
      referrerClientId: 'client-bruno',
      search: 'soraia',
    });

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining(
        '/referrals?page=2&pageSize=10&referrerClientId=client-bruno&search=soraia&status=QUALIFIED',
      ),
      expect.any(Object),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('/referrals/summary?referrerClientId=client-bruno&search=soraia'),
      expect.any(Object),
    );
    expect(String(fetchMock.mock.calls[1]?.[0])).not.toContain('status=');
  });

  it('sends billing and waitlist pagination with their filters', async () => {
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            items: [],
            pagination: { page: 2, pageSize: 10, total: 26, totalPages: 3 },
          }),
          {
            status: 200,
          },
        ),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await listBillingDispatches({
      clientId: '550e8400-e29b-41d4-a716-446655440000',
      clientReferenceId: '550e8400-e29b-41d4-a716-446655440001',
      dueDate: '2026-09-19',
      endDate: '2026-09-30',
      page: 2,
      pageSize: 10,
      search: 'maria',
      startDate: '2026-09-01',
      status: 'SCHEDULED',
    });
    await listWhatsAppPendingContacts({
      page: 2,
      pageSize: 10,
      search: 'maria',
      status: 'PENDENTE',
    });

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining(
        '/billing/dispatches?clientId=550e8400-e29b-41d4-a716-446655440000&clientReferenceId=550e8400-e29b-41d4-a716-446655440001&status=SCHEDULED&search=maria&startDate=2026-09-01&endDate=2026-09-30&dueDate=2026-09-19&page=2&pageSize=10',
      ),
      expect.any(Object),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining(
        '/whatsapp/pending-contacts?status=PENDENTE&search=maria&page=2&pageSize=10',
      ),
      expect.any(Object),
    );
  });

  it('sends billing dispatch summary filters without pagination', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ scheduled: 3, sent: 2, failed: 1, ignoredOrCanceled: 4 }), {
        status: 200,
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await getBillingDispatchSummary({
      clientId: '550e8400-e29b-41d4-a716-446655440000',
      clientReferenceId: '550e8400-e29b-41d4-a716-446655440001',
      dueDate: '2026-09-19',
      endDate: '2026-09-30',
      search: 'maria',
      startDate: '2026-09-01',
      status: 'FAILED',
    });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining(
        '/billing/dispatches/summary?clientId=550e8400-e29b-41d4-a716-446655440000&clientReferenceId=550e8400-e29b-41d4-a716-446655440001&status=FAILED&search=maria&startDate=2026-09-01&endDate=2026-09-30&dueDate=2026-09-19',
      ),
      expect.any(Object),
    );
    expect(String(fetchMock.mock.calls[0]?.[0])).not.toContain('page=');
    expect(String(fetchMock.mock.calls[0]?.[0])).not.toContain('pageSize=');
  });

  it('applies a referral reward with exactly one POST carrying only the selected reference id', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await applyReferralReward('referral-id', { clientReferenceId: 'reference-id' });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/referrals/referral-id/apply-reward'),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ clientReferenceId: 'reference-id' }),
      }),
    );
  });

  it('creates a manual referral with the exact referred reference target', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await createReferral({
      referredClientId: 'referred-client-id',
      referredClientReferenceId: 'referred-reference-id',
      referrerClientId: 'referrer-client-id',
      rewardType: 'FREE_MONTH',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/referrals'),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          referredClientId: 'referred-client-id',
          referredClientReferenceId: 'referred-reference-id',
          referrerClientId: 'referrer-client-id',
          rewardType: 'FREE_MONTH',
        }),
      }),
    );
  });

  it('creates a referred client reference in one atomic API request', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await createClientReference('referred-client-id', {
      reference: 'Novo contrato',
      planId: 'plan-id',
      recurringValue: 100,
      dueDate: '2026-11-10',
      billingNoticeDays: 5,
      referrerClientId: 'referrer-client-id',
      referralRewardType: 'FREE_MONTH',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/clients/referred-client-id/references'),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          reference: 'Novo contrato',
          planId: 'plan-id',
          recurringValue: 100,
          dueDate: '2026-11-10',
          billingNoticeDays: 5,
          referrerClientId: 'referrer-client-id',
          referralRewardType: 'FREE_MONTH',
        }),
      }),
    );
  });

  it.each([true, false, undefined, null])(
    'omits an unsupported international Billing value %s from the request JSON',
    async (unsupportedValue) => {
      const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
      vi.stubGlobal('fetch', fetchMock);
      const candidate = {
        reference: 'Contrato legado',
        planId: 'plan-id',
        recurringValue: 25,
        dueDate: '2026-11-22',
        billingNoticeDays: 5,
        internationalBillingEnabled: unsupportedValue,
      } as unknown as {
        reference: string;
        planId: string;
        recurringValue: number;
        dueDate: string;
        billingNoticeDays: number;
        internationalBillingEnabled?: boolean;
      };
      const payload = serializeClientReferencePayload(candidate, false);

      await createClientReference('client-id', payload);

      expect(payload).not.toHaveProperty('internationalBillingEnabled');
      expect(latestJsonBody(fetchMock)).not.toHaveProperty('internationalBillingEnabled');
      expect(JSON.stringify(latestJsonBody(fetchMock))).not.toContain(
        'internationalBillingEnabled',
      );
      expect(payload).toMatchObject({ reference: 'Contrato legado', recurringValue: 25 });
    },
  );

  it.each([true, false])(
    'serializes an explicit international Billing opt-in value %s only when supported',
    (internationalBillingEnabled) => {
      const payload = serializeClientReferencePayload(
        {
          reference: 'Contrato BILLING2',
          internationalBillingEnabled,
        },
        true,
      );

      expect(payload).toHaveProperty('internationalBillingEnabled', internationalBillingEnabled);
    },
  );

  it('does not invent an opt-in value when a legacy Web omits the field', () => {
    const payload = serializeClientReferencePayload({ reference: 'Contrato legado' }, true);

    expect(payload).not.toHaveProperty('internationalBillingEnabled');
  });

  it('persists edited message template name and content', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          id: 'template-id',
          name: 'Recuperação 7 dias ajustada',
          type: 'RECOVERY_DAY_7',
          content: 'Olá, {{primeiroNome}}.',
          active: true,
          variables: [],
          createdAt: '2026-09-14T00:00:00.000Z',
          updatedAt: '2026-09-14T00:00:00.000Z',
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await updateMessageTemplate('template-id', {
      name: 'Recuperação 7 dias ajustada',
      content: 'Olá, {{primeiroNome}}.',
    });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/billing/templates/template-id'),
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({
          name: 'Recuperação 7 dias ajustada',
          content: 'Olá, {{primeiroNome}}.',
        }),
      }),
    );
  });

  it('sends a compact payment DTO even when the caller passes a large object', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const largeNotes = `  ${'x'.repeat(74000)}  `;

    await payReceivable('receivable-id', {
      paymentDate: '2026-09-17',
      categoryId: '11111111-1111-4111-8111-111111111111',
      notes: largeNotes,
      receivable: { qrCodeData: 'data:image/png;base64,ignored' },
    } as never);

    const body = latestJsonBody(fetchMock);

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/receivables/receivable-id/payment'),
      expect.objectContaining({ method: 'POST' }),
    );
    expect(body).toEqual({
      paymentDate: '2026-09-17',
      categoryId: '11111111-1111-4111-8111-111111111111',
      notes: 'x'.repeat(2000),
    });
    expect(JSON.stringify(body).length).toBeLessThan(2500);
  });

  it('sends grouped payment ids with the same compact payment DTO', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await payReceivables({
      receivableIds: ['77777777-7777-4777-8777-777777777777'],
      paymentDate: '2026-09-17',
      notes: '  Pago via conferência manual  ',
      paymentGroup: { items: [{ qrCodeData: 'ignored' }] },
    } as never);

    const body = latestJsonBody(fetchMock);

    expect(body).toEqual({
      receivableIds: ['77777777-7777-4777-8777-777777777777'],
      paymentDate: '2026-09-17',
      notes: 'Pago via conferência manual',
    });
  });

  it('uses the WhatsApp conversation inbox endpoints without creating new backend routes', async () => {
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            items: [],
            pagination: { page: 1, limit: 20, total: 0, totalPages: 0 },
            summary: { totalUnreadConversations: 0, totalUnreadMessages: 0 },
          }),
          { status: 200 },
        ),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await listWhatsAppConversations({
      attendanceStatus: 'ACTIVE',
      page: 2,
      pageSize: 20,
      search: 'maria',
      status: 'OPEN',
      unreadOnly: true,
      clientId: '550e8400-e29b-41d4-a716-446655440000',
      whatsAppConnectionId: '550e8400-e29b-41d4-a716-446655440001',
    });
    await listWhatsAppConnections();
    await getWhatsAppConversation('conversation-id');
    await listWhatsAppConversationMessages('conversation-id', { page: 1, pageSize: 30 });
    await sendWhatsAppConversationMessage('conversation-id', {
      body: 'Oi',
      requestId: '2f419d6d-d81a-4ed8-9f38-c6ff02d37390',
      continueOnPreparedSuccessor: true,
    });
    await sendWhatsAppConversationMedia('conversation-id', {
      file: new File(['ogg'], 'recado.ogg', { type: 'audio/ogg' }),
      requestId: '2f419d6d-d81a-4ed8-9f38-c6ff02d37391',
    });
    await sendWhatsAppConversationVoice('conversation-id', {
      file: new File(['webm'], 'voice.webm', { type: 'audio/webm;codecs=opus' }),
      durationSeconds: 3,
      requestId: '2f419d6d-d81a-4ed8-9f38-c6ff02d37392',
    });
    await startWhatsAppConversation({
      whatsAppConnectionId: '550e8400-e29b-41d4-a716-446655440001',
      clientId: '550e8400-e29b-41d4-a716-446655440000',
      body: 'Oi',
      requestId: '2f419d6d-d81a-4ed8-9f38-c6ff02d37393',
    });
    await markWhatsAppConversationRead('conversation-id');
    await resolveWhatsAppConversation('conversation-id');
    await searchWhatsAppConversationMessages({
      conversationId: 'conversation-id',
      q: 'bruno',
      page: 2,
      pageSize: 10,
    });
    await getWhatsAppConversationMessagesAround('conversation-id', 'message-id', { limit: 15 });
    await updateWhatsAppConversationMessageReaction('conversation-id', 'message-id', '❤️');
    await updateWhatsAppConversationMessageReaction('conversation-id', 'message-id', null);
    await deleteWhatsAppConversationMessage('conversation-id', 'message-id');
    await deleteWhatsAppQuickReply('quick-reply-id');
    await listWhatsAppSavedStickers();
    await saveWhatsAppStickerMessage('message-id');
    await sendWhatsAppSavedSticker('conversation-id', 'saved-sticker-id', {
      requestId: '2f419d6d-d81a-4ed8-9f38-c6ff02d37394',
      replyToMessageId: 'reply-message-id',
    });
    await deleteWhatsAppSavedSticker('saved-sticker-id');

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining(
        '/whatsapp/conversations?page=2&limit=20&search=maria&attendanceStatus=ACTIVE&status=OPEN&unreadOnly=true&clientId=550e8400-e29b-41d4-a716-446655440000&whatsAppConnectionId=550e8400-e29b-41d4-a716-446655440001',
      ),
      expect.any(Object),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('/whatsapp/connections'),
      expect.any(Object),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      expect.stringContaining('/whatsapp/conversations/conversation-id'),
      expect.any(Object),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      expect.stringContaining('/whatsapp/conversations/conversation-id/messages?page=1&limit=30'),
      expect.any(Object),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      5,
      expect.stringContaining('/whatsapp/conversations/conversation-id/messages'),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          body: 'Oi',
          requestId: '2f419d6d-d81a-4ed8-9f38-c6ff02d37390',
          continueOnPreparedSuccessor: true,
        }),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      6,
      expect.stringContaining('/whatsapp/conversations/conversation-id/media'),
      expect.objectContaining({ method: 'POST' }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      7,
      expect.stringContaining('/whatsapp/conversations/conversation-id/voice'),
      expect.objectContaining({ method: 'POST' }),
    );
    const mediaCall = fetchMock.mock.calls[5] as
      [RequestInfo | URL, RequestInit | undefined] | undefined;
    const voiceCall = fetchMock.mock.calls[6] as
      [RequestInfo | URL, RequestInit | undefined] | undefined;
    expect(mediaCall?.[1]?.body).toBeInstanceOf(FormData);
    expect(voiceCall?.[1]?.body).toBeInstanceOf(FormData);
    const voiceFormData = voiceCall?.[1]?.body as FormData;
    expect(voiceFormData.get('requestId')).toBe('2f419d6d-d81a-4ed8-9f38-c6ff02d37392');
    expect(voiceFormData.get('durationSeconds')).toBe('3');
    expect(voiceFormData.get('file')).toBeInstanceOf(File);
    expect(voiceCall?.[1]?.headers).not.toHaveProperty('Content-Type');
    expect(fetchMock).toHaveBeenNthCalledWith(
      8,
      expect.stringContaining('/whatsapp/conversations/start'),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          whatsAppConnectionId: '550e8400-e29b-41d4-a716-446655440001',
          clientId: '550e8400-e29b-41d4-a716-446655440000',
          body: 'Oi',
          requestId: '2f419d6d-d81a-4ed8-9f38-c6ff02d37393',
        }),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      9,
      expect.stringContaining('/whatsapp/conversations/conversation-id/read'),
      expect.objectContaining({ method: 'POST' }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      10,
      expect.stringContaining('/whatsapp/conversations/conversation-id/resolve'),
      expect.objectContaining({ method: 'POST' }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      11,
      expect.stringContaining(
        '/whatsapp/messages/search?q=bruno&conversationId=conversation-id&page=2&limit=10',
      ),
      expect.any(Object),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      12,
      expect.stringContaining(
        '/whatsapp/conversations/conversation-id/messages/around/message-id?limit=15',
      ),
      expect.any(Object),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      13,
      expect.stringContaining(
        '/whatsapp/conversations/conversation-id/messages/message-id/reaction',
      ),
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ emoji: '❤️' }),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      14,
      expect.stringContaining(
        '/whatsapp/conversations/conversation-id/messages/message-id/reaction',
      ),
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ emoji: null }),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      15,
      expect.stringContaining('/whatsapp/conversations/conversation-id/messages/message-id'),
      expect.objectContaining({ method: 'DELETE' }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      16,
      expect.stringContaining('/whatsapp/quick-replies/quick-reply-id'),
      expect.objectContaining({ method: 'DELETE' }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      17,
      expect.stringContaining('/whatsapp/saved-stickers'),
      expect.any(Object),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      18,
      expect.stringContaining('/whatsapp/messages/message-id/save-sticker'),
      expect.objectContaining({ method: 'POST' }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      19,
      expect.stringContaining(
        '/whatsapp/conversations/conversation-id/saved-stickers/saved-sticker-id/send',
      ),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          requestId: '2f419d6d-d81a-4ed8-9f38-c6ff02d37394',
          replyToMessageId: 'reply-message-id',
        }),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      20,
      expect.stringContaining('/whatsapp/saved-stickers/saved-sticker-id'),
      expect.objectContaining({ method: 'DELETE' }),
    );
    expect(getWhatsAppSavedStickerMediaUrl('saved-sticker-id')).toContain(
      '/whatsapp/saved-stickers/saved-sticker-id/media',
    );
  });

  it('creates WhatsApp realtime EventSource with cookie credentials', () => {
    const eventSourceMock = vi.fn();
    vi.stubGlobal('EventSource', eventSourceMock);

    createWhatsAppRealtimeEventSource();

    expect(eventSourceMock).toHaveBeenCalledWith(expect.stringContaining('/whatsapp/events'), {
      withCredentials: true,
    });
  });

  it('downloads saved sticker preview media through authenticated fetch', async () => {
    const stickerBlob = new Blob(['webp'], { type: 'image/webp' });
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(stickerBlob, {
        status: 200,
        headers: { 'Content-Type': 'image/webp' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await getWhatsAppSavedStickerMediaBlob('saved-sticker-id');

    expect(result.type).toBe('image/webp');
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/whatsapp/saved-stickers/saved-sticker-id/media'),
      expect.objectContaining({ credentials: 'include' }),
    );
  });
  it('uses typed per-connection auto-reply endpoints and follow-up filter', async () => {
    const requestedUrls: string[] = [];
    const requestInits: Array<RequestInit | undefined> = [];
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      requestedUrls.push(
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url,
      );
      requestInits.push(init);
      return Promise.resolve(new Response(JSON.stringify({ enabled: false }), { status: 200 }));
    });
    vi.stubGlobal('fetch', fetchMock);

    await listWhatsAppAutoReplies();
    await getWhatsAppAutoReply('11111111-1111-4111-8111-111111111111');
    await updateWhatsAppAutoReply('11111111-1111-4111-8111-111111111111', {
      enabled: true,
      mode: 'AWAY',
      message: 'Retornaremos em breve.',
      cooldownMinutes: 720,
      audience: 'ALL',
      startsAt: null,
      endsAt: null,
    });
    await listWhatsAppConversations({ needsManualFollowUp: true });

    expect(requestedUrls).toEqual([
      expect.stringContaining('/whatsapp/auto-replies'),
      expect.stringContaining(
        '/whatsapp/connections/11111111-1111-4111-8111-111111111111/auto-reply',
      ),
      expect.stringContaining(
        '/whatsapp/connections/11111111-1111-4111-8111-111111111111/auto-reply',
      ),
      expect.stringContaining('/whatsapp/conversations?needsManualFollowUp=true'),
    ]);
    expect(requestInits[2]).toMatchObject({ method: 'PUT' });
  });
});

describe('WhatsApp forward API', () => {
  afterEach(() => {
    resetUnauthorizedRedirectForTests();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('sends only targetConversationId and requestId to the authenticated forward endpoint', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          id: 'forwarded-message-id',
          conversationId: 'target-conversation-id',
          isForwarded: true,
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await forwardWhatsAppConversationMessage('source-conversation-id', 'source-message-id', {
      targetConversationId: 'target-conversation-id',
      requestId: '2f419d6d-d81a-4ed8-9f38-c6ff02d37395',
    });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining(
        '/whatsapp/conversations/source-conversation-id/messages/source-message-id/forward',
      ),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          targetConversationId: 'target-conversation-id',
          requestId: '2f419d6d-d81a-4ed8-9f38-c6ff02d37395',
        }),
      }),
    );
  });
});

describe('WhatsApp conversation labels API', () => {
  afterEach(() => {
    resetUnauthorizedRedirectForTests();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('uses scoped CRUD, assignment and server-side filter contracts', async () => {
    const requestedUrls: string[] = [];
    const requestInits: Array<RequestInit | undefined> = [];
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      requestedUrls.push(
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url,
      );
      requestInits.push(init);
      return Promise.resolve(new Response(JSON.stringify([]), { status: 200 }));
    });
    vi.stubGlobal('fetch', fetchMock);
    const connectionId = '11111111-1111-4111-8111-111111111111';
    const labelId = '22222222-2222-4222-8222-222222222222';

    await listWhatsAppConversationLabels(connectionId);
    await createWhatsAppConversationLabel(connectionId, { name: 'VIP', color: 'BLUE' });
    await updateWhatsAppConversationLabel(connectionId, labelId, { color: 'RED' });
    await deleteWhatsAppConversationLabel(connectionId, labelId);
    await setWhatsAppConversationLabels('conversation-id', [labelId]);
    await listWhatsAppConversations({ labelId, unreadOnly: true, needsManualFollowUp: true });

    expect(requestedUrls[0]).toContain(`/whatsapp/connections/${connectionId}/labels`);
    expect(requestInits[1]).toMatchObject({ method: 'POST' });
    expect(requestInits[2]).toMatchObject({ method: 'PATCH' });
    expect(requestInits[3]).toMatchObject({ method: 'DELETE' });
    expect(requestInits[4]).toMatchObject({
      method: 'PUT',
      body: JSON.stringify({ labelIds: [labelId] }),
    });
    expect(requestedUrls[5]).toContain(`labelId=${labelId}`);
    expect(requestedUrls[5]).toContain('unreadOnly=true');
    expect(requestedUrls[5]).toContain('needsManualFollowUp=true');
  });
});
