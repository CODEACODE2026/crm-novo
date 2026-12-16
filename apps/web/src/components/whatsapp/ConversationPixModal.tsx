'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, FilePlus2, Loader2, QrCode, ReceiptText, Search, X } from 'lucide-react';
import {
  createManualCharge,
  createReceivablePix,
  authorizePaymentIntentWhatsAppResend,
  formatCurrency,
  formatDate,
  getClient,
  getReceivable,
  listFinancialCategories,
  listClientOptions,
  listReceivables,
  previewPaymentIntentWhatsAppForConversation,
  previewReceivablePixReplacement,
  replaceReceivablePix,
  resolvePaymentIntentWhatsAppDispatch,
  sendPaymentIntentWhatsApp,
  type ClientOption,
  type FinancialCategory,
  type PaymentIntent,
  type PixWhatsAppConversationPreview,
  type Receivable,
  type WhatsAppConversation,
} from '../../lib/crm-api';
import { IconButton } from '../ui/primitives';

function currentPix(receivable: Receivable) {
  const candidate = receivable.activePix ?? receivable.paymentIntents?.[0] ?? null;
  if (!candidate || candidate.status !== 'WAITING_PAYMENT' || !candidate.pixCopyPaste) return null;
  if (candidate.expiresAt && new Date(candidate.expiresAt).getTime() <= Date.now()) return null;
  return candidate;
}

function pixState(receivable: Receivable) {
  const intent = receivable.activePix ?? receivable.paymentIntents?.[0] ?? null;
  if (!intent) return 'PIX não gerado';
  if (intent.status === 'PAID') return 'PIX pago';
  if (intent.expiresAt && new Date(intent.expiresAt).getTime() <= Date.now()) return 'PIX expirado';
  if (intent.status === 'WAITING_PAYMENT' && intent.pixCopyPaste) return 'PIX válido';
  return `PIX ${intent.status.toLowerCase().replaceAll('_', ' ')}`;
}

type PixModalMode = 'CHOICE' | 'EXISTING' | 'MANUAL';
type ManualPayerType = 'REGISTERED_CLIENT' | 'GUEST';

export type StoredManualChargeDraft = {
  additionalMessage: string;
  amount: string;
  categoryId: string;
  createdReceivableId: string | null;
  description: string;
  dueDate: string;
  guestName: string;
  guestPhone: string;
  idempotencyKey: string;
  payerType: ManualPayerType;
  selectedClient: ClientOption | null;
  submissionAttempted: boolean;
  version: 1;
};

export function manualChargeDraftStorageKey(operatorId: string, conversationId: string) {
  return `crm:chat-pix-manual-draft:v1:${operatorId}:${conversationId}`;
}

export function initialManualChargeIdempotencyKey(operatorId: string, conversationId: string) {
  return `chat-manual-charge:${operatorId}:${conversationId}`;
}

export function newManualChargeIdempotencyKey(operatorId: string, conversationId: string) {
  return `chat-manual-charge:${operatorId.slice(0, 8)}:${conversationId.slice(0, 8)}:${crypto.randomUUID()}`;
}

export function readManualChargeDraft(
  storage: Pick<Storage, 'getItem' | 'removeItem'>,
  key: string,
) {
  const raw = storage.getItem(key);
  if (!raw) return null;
  try {
    const draft = JSON.parse(raw) as Partial<StoredManualChargeDraft>;
    if (draft.version !== 1 || typeof draft.idempotencyKey !== 'string') {
      throw new Error('invalid manual charge draft');
    }
    return draft as StoredManualChargeDraft;
  } catch {
    storage.removeItem(key);
    return null;
  }
}

export function writeManualChargeDraft(
  storage: Pick<Storage, 'setItem'>,
  key: string,
  draft: StoredManualChargeDraft,
) {
  storage.setItem(key, JSON.stringify(draft));
}

function todayInSaoPaulo() {
  const parts = new Intl.DateTimeFormat('en-US', {
    day: '2-digit',
    month: '2-digit',
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
  })
    .formatToParts(new Date())
    .reduce<Record<string, string>>((result, part) => {
      result[part.type] = part.value;
      return result;
    }, {});
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function ConversationPixModal({
  conversation,
  operatorId,
  onClose,
  onSent,
}: {
  conversation: WhatsAppConversation;
  operatorId: string;
  onClose: () => void;
  onSent: () => void;
}) {
  const [mode, setMode] = useState<PixModalMode>('CHOICE');
  const [search, setSearch] = useState('');
  const [clients, setClients] = useState<ClientOption[]>([]);
  const [selectedClient, setSelectedClient] = useState<ClientOption | null>(null);
  const [receivables, setReceivables] = useState<Receivable[]>([]);
  const [selectedReceivable, setSelectedReceivable] = useState<Receivable | null>(null);
  const [intent, setIntent] = useState<PaymentIntent | null>(null);
  const [preview, setPreview] = useState<PixWhatsAppConversationPreview | null>(null);
  const [additionalMessage, setAdditionalMessage] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [reviewing, setReviewing] = useState(false);
  const [resolution, setResolution] = useState<
    'CONFIRMED_SENT' | 'CONFIRMED_NOT_SENT' | 'STILL_UNKNOWN'
  >('STILL_UNKNOWN');
  const [resolutionJustification, setResolutionJustification] = useState('');
  const [resendAuthorization, setResendAuthorization] = useState<string | null>(null);
  const requestIdRef = useRef<string | null>(null);
  const [manualChargeIdempotencyKey, setManualChargeIdempotencyKey] = useState(() =>
    initialManualChargeIdempotencyKey(operatorId, conversation.id),
  );
  const manualChargeActionRef = useRef(false);
  const manualDraftRemoteSyncRef = useRef(false);
  const [manualDraftHydrated, setManualDraftHydrated] = useState(false);
  const [manualSubmissionAttempted, setManualSubmissionAttempted] = useState(false);
  const [createdReceivableId, setCreatedReceivableId] = useState<string | null>(null);
  const [categories, setCategories] = useState<FinancialCategory[]>([]);
  const [payerType, setPayerType] = useState<ManualPayerType>(
    conversation.client ? 'REGISTERED_CLIENT' : 'GUEST',
  );
  const [manualDescription, setManualDescription] = useState('');
  const [manualAmount, setManualAmount] = useState('');
  const [manualCategoryId, setManualCategoryId] = useState('');
  const [manualDueDate, setManualDueDate] = useState(todayInSaoPaulo);
  const [guestName, setGuestName] = useState(
    conversation.contactName ?? conversation.displayName ?? '',
  );
  const [guestPhone, setGuestPhone] = useState(conversation.phone);
  const [manualChargeCreated, setManualChargeCreated] = useState(false);

  const manualDraftStorageKey = useMemo(
    () => manualChargeDraftStorageKey(operatorId, conversation.id),
    [conversation.id, operatorId],
  );

  useEffect(() => {
    const draft = readManualChargeDraft(window.localStorage, manualDraftStorageKey);
    if (!draft) {
      setManualDraftHydrated(true);
      return;
    }

    try {
      setMode('MANUAL');
      setAdditionalMessage(draft.additionalMessage ?? '');
      setManualAmount(draft.amount ?? '');
      setManualCategoryId(draft.categoryId ?? '');
      setManualDescription(draft.description ?? '');
      setManualDueDate(draft.dueDate ?? todayInSaoPaulo());
      setGuestName(draft.guestName ?? conversation.contactName ?? conversation.displayName ?? '');
      setGuestPhone(draft.guestPhone ?? conversation.phone);
      setManualChargeIdempotencyKey(draft.idempotencyKey);
      setPayerType(draft.payerType === 'REGISTERED_CLIENT' ? 'REGISTERED_CLIENT' : 'GUEST');
      setSelectedClient(draft.selectedClient ?? null);
      setManualSubmissionAttempted(Boolean(draft.submissionAttempted));
      setCreatedReceivableId(draft.createdReceivableId ?? null);
      if (draft.createdReceivableId) {
        void getReceivable(draft.createdReceivableId)
          .then((receivable) => {
            setSelectedReceivable(receivable);
            setManualChargeCreated(true);
          })
          .catch(() => {
            setError('A cobrança criada não pôde ser recuperada. Verifique o financeiro.');
          });
      }
    } finally {
      setManualDraftHydrated(true);
    }
  }, [
    conversation.contactName,
    conversation.displayName,
    conversation.phone,
    manualDraftStorageKey,
  ]);

  useEffect(() => {
    function synchronizeManualDraft(event: StorageEvent) {
      if (event.storageArea !== window.localStorage || event.key !== manualDraftStorageKey) return;
      const draft = readManualChargeDraft(window.localStorage, manualDraftStorageKey);
      if (!draft) return;
      manualDraftRemoteSyncRef.current = true;
      setMode('MANUAL');
      setAdditionalMessage(draft.additionalMessage);
      setManualAmount(draft.amount);
      setManualCategoryId(draft.categoryId);
      setManualDescription(draft.description);
      setManualDueDate(draft.dueDate);
      setGuestName(draft.guestName);
      setGuestPhone(draft.guestPhone);
      setManualChargeIdempotencyKey(draft.idempotencyKey);
      setPayerType(draft.payerType);
      setSelectedClient(draft.selectedClient);
      setManualSubmissionAttempted(draft.submissionAttempted);
      setCreatedReceivableId(draft.createdReceivableId);
      if (draft.createdReceivableId) {
        void getReceivable(draft.createdReceivableId).then((receivable) => {
          setSelectedReceivable(receivable);
          setManualChargeCreated(true);
        });
      } else {
        setSelectedReceivable(null);
        setManualChargeCreated(false);
        setIntent(null);
      }
    }

    window.addEventListener('storage', synchronizeManualDraft);
    return () => window.removeEventListener('storage', synchronizeManualDraft);
  }, [manualDraftStorageKey]);

  useEffect(() => {
    if (!manualDraftHydrated || mode !== 'MANUAL') return;
    if (manualDraftRemoteSyncRef.current) {
      manualDraftRemoteSyncRef.current = false;
      return;
    }
    const draft: StoredManualChargeDraft = {
      additionalMessage,
      amount: manualAmount,
      categoryId: manualCategoryId,
      createdReceivableId,
      description: manualDescription,
      dueDate: manualDueDate,
      guestName,
      guestPhone,
      idempotencyKey: manualChargeIdempotencyKey,
      payerType,
      selectedClient,
      submissionAttempted: manualSubmissionAttempted,
      version: 1,
    };
    writeManualChargeDraft(window.localStorage, manualDraftStorageKey, draft);
  }, [
    additionalMessage,
    createdReceivableId,
    guestName,
    guestPhone,
    manualAmount,
    manualCategoryId,
    manualChargeIdempotencyKey,
    manualDescription,
    manualDraftHydrated,
    manualDueDate,
    manualDraftStorageKey,
    manualSubmissionAttempted,
    mode,
    payerType,
    selectedClient,
  ]);

  useEffect(() => {
    if (mode !== 'MANUAL' || categories.length) return;
    setLoading(true);
    setError('');
    void listFinancialCategories()
      .then((items) => {
        const eligible = items.filter((category) => category.active && category.type === 'ENTRADA');
        setCategories(eligible);
        setManualCategoryId((current) => current || eligible[0]?.id || '');
      })
      .catch((cause) =>
        setError(cause instanceof Error ? cause.message : 'Falha ao carregar categorias.'),
      )
      .finally(() => setLoading(false));
  }, [categories.length, mode]);

  useEffect(() => {
    if (mode !== 'MANUAL' || !conversation.client || selectedClient) return;
    setLoading(true);
    setError('');
    void getClient(conversation.client.id)
      .then((client) => {
        setSelectedClient({
          email: client.email ?? null,
          id: client.id,
          name: client.name,
          phoneCountry: client.phoneCountry ?? null,
          phoneE164: client.phoneE164 ?? null,
          phoneNormalized: client.phoneNormalized,
          preferredPixProvider: client.preferredPixProvider ?? null,
          reference: client.reference,
        });
        setSearch(client.name);
      })
      .catch((cause) =>
        setError(cause instanceof Error ? cause.message : 'Falha ao carregar cliente vinculado.'),
      )
      .finally(() => setLoading(false));
  }, [conversation.client, mode, selectedClient]);

  useEffect(() => {
    if (mode === 'CHOICE' || (mode === 'MANUAL' && payerType === 'GUEST')) {
      setClients([]);
      return;
    }
    const term = search.trim();
    if (term.length < 2) {
      setClients([]);
      return;
    }
    const timer = window.setTimeout(() => {
      setLoading(true);
      setError('');
      void listClientOptions(term, { limit: 12 })
        .then(setClients)
        .catch((cause) => setError(cause instanceof Error ? cause.message : 'Falha ao pesquisar.'))
        .finally(() => setLoading(false));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [mode, payerType, search]);

  useEffect(() => {
    setReviewing(false);
    setPreview(null);
    setResendAuthorization(null);
    setResolutionJustification('');
    requestIdRef.current = null;
    setIntent(selectedReceivable ? currentPix(selectedReceivable) : null);
  }, [selectedReceivable]);

  const eligibleReceivables = useMemo(
    () =>
      receivables.filter(
        (item) =>
          item.sourceKind !== 'LEGACY_IMPORT' &&
          (item.displayStatus === 'PENDENTE' || item.displayStatus === 'VENCIDO'),
      ),
    [receivables],
  );

  async function selectClient(client: ClientOption) {
    setSelectedClient(client);
    setSearch(client.name);
    setClients([]);
    setSelectedReceivable(null);
    setReceivables([]);
    if (mode === 'MANUAL') return;
    setLoading(true);
    setError('');
    try {
      const result = await listReceivables({ clientId: client.id, page: 1, pageSize: 100 });
      setReceivables(result.items);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Falha ao carregar cobranças.');
    } finally {
      setLoading(false);
    }
  }

  async function preparePix() {
    if (!selectedReceivable) return;
    setLoading(true);
    setError('');
    try {
      const existing =
        selectedReceivable.activePix ?? selectedReceivable.paymentIntents?.[0] ?? null;
      let next: PaymentIntent;
      if (existing?.status === 'WAITING_PAYMENT') {
        const provider = existing.provider;
        await previewReceivablePixReplacement(selectedReceivable.id, { provider });
        next = await replaceReceivablePix(selectedReceivable.id, {
          provider,
          expectedCurrentIntentId: existing.id,
          reason: 'Renovação solicitada no atendimento WhatsApp.',
          idempotencyKey: `chat-pix-renew:${selectedReceivable.id}:${existing.id}`,
        });
      } else {
        next = await createReceivablePix(
          selectedReceivable.id,
          selectedClient?.preferredPixProvider ?? undefined,
        );
      }
      setIntent(next);
      setSelectedReceivable((current) =>
        current ? { ...current, activePix: next, paymentIntents: [next] } : current,
      );
      setReviewing(false);
      setPreview(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Não foi possível gerar ou renovar o PIX.');
    } finally {
      setLoading(false);
    }
  }

  function writeManualDraft(overrides: Partial<StoredManualChargeDraft> = {}) {
    const draft: StoredManualChargeDraft = {
      additionalMessage,
      amount: manualAmount,
      categoryId: manualCategoryId,
      createdReceivableId,
      description: manualDescription,
      dueDate: manualDueDate,
      guestName,
      guestPhone,
      idempotencyKey: manualChargeIdempotencyKey,
      payerType,
      selectedClient,
      submissionAttempted: manualSubmissionAttempted,
      version: 1,
      ...overrides,
    };
    writeManualChargeDraft(window.localStorage, manualDraftStorageKey, draft);
  }

  function startNewManualCharge() {
    const nextPayerType: ManualPayerType = conversation.client ? 'REGISTERED_CLIENT' : 'GUEST';
    const nextClient = conversation.client ? selectedClient : null;
    const nextIdempotencyKey = newManualChargeIdempotencyKey(operatorId, conversation.id);
    const nextDraft: StoredManualChargeDraft = {
      additionalMessage: '',
      amount: '',
      categoryId: categories[0]?.id ?? '',
      createdReceivableId: null,
      description: '',
      dueDate: todayInSaoPaulo(),
      guestName: conversation.contactName ?? conversation.displayName ?? '',
      guestPhone: conversation.phone,
      idempotencyKey: nextIdempotencyKey,
      payerType: nextPayerType,
      selectedClient: nextClient,
      submissionAttempted: false,
      version: 1,
    };
    writeManualChargeDraft(window.localStorage, manualDraftStorageKey, nextDraft);
    setMode('MANUAL');
    setManualChargeIdempotencyKey(nextIdempotencyKey);
    setManualDescription('');
    setManualAmount('');
    setManualCategoryId(categories[0]?.id ?? '');
    setManualDueDate(todayInSaoPaulo());
    setPayerType(nextPayerType);
    setSelectedClient(nextClient);
    setGuestName(conversation.contactName ?? conversation.displayName ?? '');
    setGuestPhone(conversation.phone);
    setAdditionalMessage('');
    setManualSubmissionAttempted(false);
    setCreatedReceivableId(null);
    setManualChargeCreated(false);
    setSelectedReceivable(null);
    setIntent(null);
    setPreview(null);
    setReviewing(false);
    setError('');
  }

  async function createConversationManualCharge() {
    if (manualChargeActionRef.current || loading) return;
    const amount = Number(manualAmount.replace(',', '.'));
    const description = manualDescription.trim();
    if (
      !description ||
      !manualCategoryId ||
      !manualDueDate ||
      !Number.isFinite(amount) ||
      amount <= 0
    ) {
      setError('Preencha descrição, categoria, valor e vencimento antes de criar.');
      return;
    }
    if (payerType === 'REGISTERED_CLIENT' && !selectedClient) {
      setError('Selecione um cliente cadastrado para continuar.');
      return;
    }
    if (payerType === 'GUEST' && (guestName.trim().length < 2 || guestPhone.trim().length < 8)) {
      setError('Informe nome e telefone válidos para o pagador avulso.');
      return;
    }

    manualChargeActionRef.current = true;
    setManualSubmissionAttempted(true);
    writeManualDraft({ submissionAttempted: true });
    setLoading(true);
    setError('');
    try {
      const receivable = await createManualCharge({
        amount,
        categoryId: manualCategoryId,
        description,
        dueDate: manualDueDate,
        idempotencyKey: manualChargeIdempotencyKey,
        payerType,
        ...(payerType === 'REGISTERED_CLIENT'
          ? { clientId: selectedClient!.id }
          : { payerName: guestName.trim(), payerPhone: guestPhone.trim() }),
      });
      setSelectedReceivable(receivable);
      setCreatedReceivableId(receivable.id);
      writeManualDraft({ createdReceivableId: receivable.id, submissionAttempted: true });
      setIntent(currentPix(receivable));
      setManualChargeCreated(true);
      setPreview(null);
      setReviewing(false);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Não foi possível criar a cobrança. Tente novamente para recuperar a mesma cobrança.',
      );
    } finally {
      setLoading(false);
      manualChargeActionRef.current = false;
    }
  }

  async function reviewSend() {
    if (!intent || !selectedReceivable) return;
    setLoading(true);
    setError('');
    try {
      setPreview(await previewPaymentIntentWhatsAppForConversation(intent.id, conversation.id));
      setReviewing(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Não foi possível validar a prévia.');
    } finally {
      setLoading(false);
    }
  }

  async function confirmSend() {
    if (!intent || !preview || !selectedReceivable) return;
    setLoading(true);
    setError('');
    const requestId = requestIdRef.current ?? crypto.randomUUID();
    requestIdRef.current = requestId;
    try {
      const result = await sendPaymentIntentWhatsApp(intent.id, {
        conversationId: conversation.id,
        requestId,
        ...(additionalMessage.trim() ? { additionalMessage: additionalMessage.trim() } : {}),
        ...(resendAuthorization ? { resendAuthorization } : {}),
      });
      if (!result.success) {
        setPreview(await previewPaymentIntentWhatsAppForConversation(intent.id, conversation.id));
        throw new Error(result.errorMessage ?? 'O provedor não confirmou o envio.');
      }
      onSent();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Falha ao enviar o PIX.');
    } finally {
      setLoading(false);
    }
  }

  async function resolveUncertainSend() {
    if (!intent || !preview?.lastDispatch || resolutionJustification.trim().length < 10) return;
    setLoading(true);
    setError('');
    try {
      await resolvePaymentIntentWhatsAppDispatch(intent.id, preview.lastDispatch.id, {
        conversationId: conversation.id,
        resolution,
        justification: resolutionJustification.trim(),
      });
      if (resolution === 'CONFIRMED_NOT_SENT') requestIdRef.current = null;
      setResolutionJustification('');
      setPreview(await previewPaymentIntentWhatsAppForConversation(intent.id, conversation.id));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Falha ao resolver o envio incerto.');
    } finally {
      setLoading(false);
    }
  }

  async function authorizeResend() {
    if (!intent || !preview?.lastDispatch || resolutionJustification.trim().length < 10) return;
    setLoading(true);
    setError('');
    try {
      const authorization = await authorizePaymentIntentWhatsAppResend(
        intent.id,
        preview.lastDispatch.id,
        {
          conversationId: conversation.id,
          confirmed: true,
          justification: resolutionJustification.trim(),
        },
      );
      setResendAuthorization(authorization.authorization);
      requestIdRef.current = crypto.randomUUID();
      setResolutionJustification('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Falha ao autorizar o reenvio.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="modal-backdrop conversation-pix-modal-backdrop" role="presentation">
      <section className="modal conversation-pix-modal" aria-labelledby="conversation-pix-title">
        <header className="modal-header">
          <div>
            <h2 id="conversation-pix-title">
              <QrCode size={20} /> Enviar PIX
            </h2>
            <p>
              Destino: <strong>{conversation.displayName}</strong> · {conversation.phone}
            </p>
          </div>
          <IconButton icon={X} label="Fechar envio de PIX" disabled={loading} onClick={onClose} />
        </header>

        <div className="conversation-pix-modal-content">
          {mode === 'CHOICE' ? (
            <div className="conversation-pix-mode-menu" aria-label="Escolha o fluxo PIX">
              <button type="button" onClick={() => setMode('EXISTING')}>
                <ReceiptText size={21} />
                <span>
                  <strong>Enviar cobrança existente</strong>
                  <small>Pesquise um cliente e reutilize uma cobrança pendente.</small>
                </span>
              </button>
              <button type="button" onClick={() => setMode('MANUAL')}>
                <FilePlus2 size={21} />
                <span>
                  <strong>Criar cobrança avulsa</strong>
                  <small>Crie, gere o PIX e envie sem sair da conversa.</small>
                </span>
              </button>
            </div>
          ) : null}

          {mode !== 'CHOICE' && !manualChargeCreated ? (
            <button
              className="conversation-pix-back"
              type="button"
              onClick={() => setMode('CHOICE')}
            >
              Voltar às opções
            </button>
          ) : null}

          {mode === 'MANUAL' && !manualChargeCreated ? (
            <div className="conversation-pix-manual-form">
              <div className="conversation-pix-stepper" aria-label="Etapas da cobrança avulsa">
                <strong>1. Criar cobrança</strong>
                <span>2. Gerar PIX</span>
                <span>3. Revisar e enviar</span>
              </div>
              <fieldset className="conversation-pix-payer-choice">
                <legend>Pagador</legend>
                <label className={payerType === 'REGISTERED_CLIENT' ? 'active' : ''}>
                  <input
                    checked={payerType === 'REGISTERED_CLIENT'}
                    disabled={manualSubmissionAttempted}
                    name="conversation-pix-payer"
                    type="radio"
                    onChange={() => setPayerType('REGISTERED_CLIENT')}
                  />
                  Cliente cadastrado
                </label>
                <label className={payerType === 'GUEST' ? 'active' : ''}>
                  <input
                    checked={payerType === 'GUEST'}
                    disabled={manualSubmissionAttempted}
                    name="conversation-pix-payer"
                    type="radio"
                    onChange={() => setPayerType('GUEST')}
                  />
                  <span>
                    Contato avulso
                    <small>Não cria cliente automaticamente.</small>
                  </span>
                </label>
              </fieldset>
              {payerType === 'GUEST' ? (
                <div className="conversation-pix-form-grid">
                  <label className="field">
                    <span>Nome do pagador</span>
                    <input
                      disabled={manualSubmissionAttempted}
                      value={guestName}
                      onChange={(event) => setGuestName(event.target.value)}
                    />
                  </label>
                  <label className="field">
                    <span>Telefone do pagador</span>
                    <input
                      disabled={manualSubmissionAttempted}
                      inputMode="tel"
                      value={guestPhone}
                      onChange={(event) => setGuestPhone(event.target.value)}
                    />
                  </label>
                </div>
              ) : null}
            </div>
          ) : null}

          {mode === 'EXISTING' ||
          (mode === 'MANUAL' && payerType === 'REGISTERED_CLIENT' && !manualChargeCreated) ? (
            <label className="field conversation-pix-search">
              <span>
                {mode === 'MANUAL' ? 'Cliente da cobrança' : 'Pesquisar titular da cobrança'}
              </span>
              <div>
                <Search size={17} />
                <input
                  disabled={mode === 'MANUAL' && manualSubmissionAttempted}
                  value={search}
                  placeholder="Nome, telefone ou código"
                  onChange={(event) => setSearch(event.target.value)}
                />
              </div>
            </label>
          ) : null}
          {clients.length &&
          (mode === 'EXISTING' || (mode === 'MANUAL' && payerType === 'REGISTERED_CLIENT')) ? (
            <div className="conversation-pix-client-results" role="listbox">
              {clients.map((client) => (
                <button
                  key={client.id}
                  type="button"
                  disabled={mode === 'MANUAL' && manualSubmissionAttempted}
                  onClick={() => void selectClient(client)}
                >
                  <strong>{client.name}</strong>
                  <span>
                    {client.reference} · {client.phoneNormalized}
                  </span>
                </button>
              ))}
            </div>
          ) : null}

          {selectedClient &&
          mode !== 'CHOICE' &&
          (mode === 'EXISTING' || payerType === 'REGISTERED_CLIENT') ? (
            <p className="conversation-pix-holder">
              <span>Titular</span>
              <strong>{selectedClient.name}</strong>
              <small>{selectedClient.reference}</small>
            </p>
          ) : null}

          {selectedClient && mode === 'EXISTING' ? (
            <div className="conversation-pix-receivables">
              <span>Cobranças pendentes</span>
              {eligibleReceivables.length ? (
                eligibleReceivables.map((receivable) => (
                  <button
                    key={receivable.id}
                    className={selectedReceivable?.id === receivable.id ? 'active' : ''}
                    type="button"
                    onClick={() => setSelectedReceivable(receivable)}
                  >
                    <span>
                      <strong>{receivable.description}</strong>
                      <small>Vencimento {formatDate(receivable.dueDate)}</small>
                    </span>
                    <span>
                      <strong>{formatCurrency(receivable.amount)}</strong>
                      <small>{pixState(receivable)}</small>
                    </span>
                  </button>
                ))
              ) : (
                <p>Nenhuma cobrança pendente elegível.</p>
              )}
            </div>
          ) : null}

          {mode === 'MANUAL' && !manualChargeCreated ? (
            <div className="conversation-pix-form-grid">
              <label className="field conversation-pix-form-wide">
                <span>Descrição</span>
                <input
                  disabled={manualSubmissionAttempted}
                  maxLength={160}
                  value={manualDescription}
                  onChange={(event) => setManualDescription(event.target.value)}
                />
              </label>
              <label className="field">
                <span>Categoria</span>
                <select
                  disabled={manualSubmissionAttempted}
                  value={manualCategoryId}
                  onChange={(event) => setManualCategoryId(event.target.value)}
                >
                  <option value="">Selecione</option>
                  {categories.map((category) => (
                    <option key={category.id} value={category.id}>
                      {category.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>Valor em reais</span>
                <input
                  disabled={manualSubmissionAttempted}
                  inputMode="decimal"
                  min="0.01"
                  step="0.01"
                  type="number"
                  value={manualAmount}
                  onChange={(event) => setManualAmount(event.target.value)}
                />
              </label>
              <label className="field">
                <span>Vencimento</span>
                <input
                  disabled={manualSubmissionAttempted}
                  min={todayInSaoPaulo()}
                  type="date"
                  value={manualDueDate}
                  onChange={(event) => setManualDueDate(event.target.value)}
                />
              </label>
              <div className="conversation-pix-recipient">
                <span>Destinatário da conversa</span>
                <strong>{conversation.displayName}</strong>
                <small>{conversation.phone}</small>
              </div>
              <button
                className="primary-button conversation-pix-form-wide"
                type="button"
                disabled={loading || !manualDraftHydrated}
                onClick={() => void createConversationManualCharge()}
              >
                {loading ? <Loader2 className="spin" size={17} /> : <FilePlus2 size={17} />}{' '}
                {manualSubmissionAttempted ? 'Recuperar cobrança' : 'Criar cobrança'}
              </button>
              {manualSubmissionAttempted ? (
                <div className="conversation-pix-form-wide">
                  <p className="form-warning" role="status">
                    Esta tentativa está vinculada ao rascunho salvo. Os dados ficam bloqueados até a
                    cobrança ser recuperada ou você iniciar uma nova cobrança explicitamente.
                  </p>
                  <button className="secondary-button" type="button" onClick={startNewManualCharge}>
                    Iniciar nova cobrança
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}

          {mode === 'MANUAL' && manualChargeCreated && selectedReceivable ? (
            <div className="conversation-pix-created-summary">
              <div className="conversation-pix-stepper active-second">
                <strong>1. Cobrança criada</strong>
                <strong>2. Gerar PIX</strong>
                <span>3. Revisar e enviar</span>
              </div>
              <p className="form-success">
                Cobrança criada e preservada. Fechar este modal não cancela nem duplica o recebível.
              </p>
              <dl>
                <div>
                  <dt>Descrição</dt>
                  <dd>{selectedReceivable.description}</dd>
                </div>
                <div>
                  <dt>Valor</dt>
                  <dd>{formatCurrency(selectedReceivable.amount)}</dd>
                </div>
                <div>
                  <dt>Vencimento</dt>
                  <dd>{formatDate(selectedReceivable.dueDate)}</dd>
                </div>
              </dl>
              <button className="secondary-button" type="button" onClick={startNewManualCharge}>
                Iniciar nova cobrança
              </button>
            </div>
          ) : null}

          {selectedReceivable && mode !== 'CHOICE' ? (
            <div className="conversation-pix-actions">
              {!intent ? (
                <button
                  className="secondary-button"
                  type="button"
                  disabled={loading}
                  onClick={() => void preparePix()}
                >
                  {selectedReceivable.activePix ? 'Renovar PIX' : 'Gerar PIX'}
                </button>
              ) : null}
              {intent ? (
                <button
                  className="secondary-button"
                  type="button"
                  disabled={loading}
                  onClick={() => void reviewSend()}
                >
                  Revisar envio
                </button>
              ) : null}
            </div>
          ) : null}

          {reviewing && preview ? (
            <div className="conversation-pix-review">
              <div className="conversation-pix-review-heading">
                <CheckCircle2 size={18} />
                <strong>Confirmação obrigatória</strong>
              </div>
              <dl>
                <div>
                  <dt>Destinatário</dt>
                  <dd>
                    {preview.conversation.displayName} · {preview.conversation.phoneMasked}
                  </dd>
                </div>
                <div>
                  <dt>Titular</dt>
                  <dd>{preview.holder.name}</dd>
                </div>
                <div>
                  <dt>Valor</dt>
                  <dd>{formatCurrency(preview.paymentIntent.amount)}</dd>
                </div>
              </dl>
              <div className="conversation-pix-message-preview">
                <strong>{preview.message.title}</strong>
                <p>{preview.message.body}</p>
                <span>{preview.message.buttonLabel}</span>
              </div>
              {preview.lastDispatch?.uncertain ? (
                <div className="conversation-pix-send-resolution" role="alert">
                  <strong>Envio não confirmado</strong>
                  <p>
                    Verifique a conversa. A ausência no histórico local não comprova ausência de
                    envio remoto. Timeout, reinício ou perda de conexão mantêm o bloqueio até haver
                    evidência conclusiva.
                  </p>
                  <label className="field">
                    <span>Resultado verificado</span>
                    <select
                      value={resolution}
                      onChange={(event) => setResolution(event.target.value as typeof resolution)}
                    >
                      <option value="STILL_UNKNOWN">Ainda desconhecido</option>
                      <option value="CONFIRMED_SENT">Confirmado enviado</option>
                      {preview.lastDispatch.canResolveNotSent ? (
                        <option value="CONFIRMED_NOT_SENT">Comprovadamente não enviado</option>
                      ) : null}
                    </select>
                  </label>
                  <label className="field">
                    <span>Justificativa obrigatória</span>
                    <textarea
                      maxLength={500}
                      value={resolutionJustification}
                      onChange={(event) => setResolutionJustification(event.target.value)}
                    />
                  </label>
                  <button
                    className="secondary-button"
                    type="button"
                    disabled={loading || resolutionJustification.trim().length < 10}
                    onClick={() => void resolveUncertainSend()}
                  >
                    Registrar resolução
                  </button>
                </div>
              ) : null}
              {preview.lastDispatch?.status === 'IGNORED' &&
              preview.lastDispatch.errorCode === 'CHAT_PIX_RESOLVED_CONFIRMED_SENT' ? (
                <p className="form-warning" role="status">
                  O envio foi confirmado manualmente no provedor e permanece bloqueado contra
                  duplicidade. Nenhum status SENT ou identificador remoto foi inventado.
                </p>
              ) : null}
              {preview.lastDispatch?.canResend && !resendAuthorization ? (
                <div className="conversation-pix-send-resolution">
                  <strong>PIX já enviado</strong>
                  <p>
                    O bloqueio de duplicidade está ativo. Autorize explicitamente somente se deseja
                    reenviar.
                  </p>
                  <p>
                    Último envio:{' '}
                    {new Date(
                      preview.lastDispatch.sentAt ?? preview.lastDispatch.updatedAt,
                    ).toLocaleString('pt-BR')}
                  </p>
                  <label className="field">
                    <span>Justificativa obrigatória</span>
                    <textarea
                      maxLength={500}
                      value={resolutionJustification}
                      onChange={(event) => setResolutionJustification(event.target.value)}
                    />
                  </label>
                  <button
                    className="secondary-button"
                    type="button"
                    disabled={loading || resolutionJustification.trim().length < 10}
                    onClick={() => void authorizeResend()}
                  >
                    Reenviar PIX
                  </button>
                </div>
              ) : null}
              {resendAuthorization ? (
                <p className="form-success">
                  Reenvio autorizado por poucos minutos. Confirme abaixo para consumir a
                  autorização.
                </p>
              ) : null}
              <label className="field">
                <span>Mensagem adicional (opcional)</span>
                <textarea
                  maxLength={500}
                  value={additionalMessage}
                  placeholder=""
                  onChange={(event) => setAdditionalMessage(event.target.value)}
                />
              </label>
              {additionalMessage.trim() ? (
                <p className="conversation-pix-extra-preview">{additionalMessage.trim()}</p>
              ) : null}
              <button
                className="primary-button"
                type="button"
                disabled={
                  loading ||
                  conversation.id !== preview.conversation.id ||
                  Boolean(
                    preview.lastDispatch?.blocking &&
                    !(preview.lastDispatch.canResend && resendAuthorization),
                  )
                }
                onClick={() => void confirmSend()}
              >
                {loading ? <Loader2 className="spin" size={17} /> : <QrCode size={17} />}{' '}
                {resendAuthorization
                  ? 'Confirmar reenvio nesta conversa'
                  : 'Confirmar e enviar nesta conversa'}
              </button>
            </div>
          ) : null}

          {loading ? (
            <p className="conversation-pix-loading">
              <Loader2 className="spin" size={17} /> Validando...
            </p>
          ) : null}
          {error ? (
            <p className="form-error" role="alert">
              {error}
            </p>
          ) : null}
        </div>
      </section>
    </div>
  );
}
