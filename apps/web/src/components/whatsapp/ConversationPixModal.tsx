'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, FilePlus2, Loader2, QrCode, ReceiptText, Search, X } from 'lucide-react';
import {
  authorizeIdenticalManualChargeConversationAttempt,
  authorizeNextManualChargeConversationAttempt,
  beginManualChargeConversationAttempt,
  createConversationManualCharge,
  createReceivablePix,
  discardManualChargeConversationDraft,
  authorizePaymentIntentWhatsAppResend,
  formatCurrency,
  formatDate,
  getClient,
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
  type ManualChargeConversationAttempt,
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
  if (intent.remoteState === 'UNCERTAIN') return 'PIX com resultado externo incerto';
  if (intent.remoteState === 'RESERVED' || intent.remoteState === 'DISPATCHING') {
    return 'PIX aguardando confirmação externa';
  }
  if (intent.status === 'PAID') return 'PIX pago';
  if (intent.expiresAt && new Date(intent.expiresAt).getTime() <= Date.now()) return 'PIX expirado';
  if (intent.status === 'WAITING_PAYMENT' && intent.pixCopyPaste) return 'PIX válido';
  return `PIX ${intent.status.toLowerCase().replaceAll('_', ' ')}`;
}

type PixModalMode = 'CHOICE' | 'EXISTING' | 'MANUAL';
type ManualPayerType = 'REGISTERED_CLIENT' | 'GUEST';

export interface ManualChargeDraftValidationInput {
  amount: string;
  categoryId: string;
  description: string;
  dueDate: string;
  guestName: string;
  guestPhone: string;
  payerType: ManualPayerType;
  selectedClientId: string | null;
  today: string;
}

export function manualChargeDraftValidationMessage({
  amount,
  categoryId,
  description,
  dueDate,
  guestName,
  guestPhone,
  payerType,
  selectedClientId,
  today,
}: ManualChargeDraftValidationInput) {
  if (!description.trim()) return 'Informe a descrição da cobrança.';
  if (!categoryId) return 'Selecione uma categoria financeira.';
  const parsedAmount = Number(amount.replace(',', '.'));
  if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
    return 'Informe um valor maior que zero.';
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate) || dueDate < today) {
    return 'Informe um vencimento válido, igual ou posterior a hoje.';
  }
  if (payerType === 'REGISTERED_CLIENT' && !selectedClientId) {
    return 'Selecione um cliente cadastrado para continuar.';
  }
  if (payerType === 'GUEST' && guestName.trim().length < 2) {
    return 'Informe o nome do pagador avulso.';
  }
  if (payerType === 'GUEST' && guestPhone.replace(/\D/g, '').length < 8) {
    return 'Informe um telefone válido para o pagador avulso.';
  }
  return null;
}

export type StoredManualChargeAttemptRef = {
  attemptId: string;
  operatorId: string;
  version: 2;
};

const manualChargeAttemptStoragePrefix = 'crm:chat-pix-manual-attempt:v2:';

export function manualChargeAttemptStorageKey(operatorId: string, conversationId: string) {
  return `${manualChargeAttemptStoragePrefix}${operatorId}:${conversationId}`;
}

export function readManualChargeAttemptRef(
  storage: Pick<Storage, 'getItem' | 'removeItem'>,
  key: string,
) {
  const raw = storage.getItem(key);
  if (!raw) return null;
  try {
    const reference = JSON.parse(raw) as Partial<StoredManualChargeAttemptRef>;
    if (
      reference.version !== 2 ||
      typeof reference.attemptId !== 'string' ||
      typeof reference.operatorId !== 'string'
    ) {
      throw new Error('invalid manual charge attempt reference');
    }
    return reference as StoredManualChargeAttemptRef;
  } catch {
    storage.removeItem(key);
    return null;
  }
}

export function writeManualChargeAttemptRef(
  storage: Pick<Storage, 'setItem'>,
  key: string,
  reference: StoredManualChargeAttemptRef,
) {
  storage.setItem(key, JSON.stringify(reference));
}

export function clearManualChargeAttemptRefsForOtherOperators(
  storage: Pick<Storage, 'key' | 'length' | 'removeItem'>,
  operatorId: string,
) {
  const ownPrefix = `${manualChargeAttemptStoragePrefix}${operatorId}:`;
  for (let index = storage.length - 1; index >= 0; index -= 1) {
    const key = storage.key(index);
    if (key?.startsWith(manualChargeAttemptStoragePrefix) && !key.startsWith(ownPrefix)) {
      storage.removeItem(key);
    }
  }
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
  const manualChargeActionRef = useRef(false);
  const [manualAttemptId, setManualAttemptId] = useState<string | null>(null);
  const [manualAttemptHydrated, setManualAttemptHydrated] = useState(false);
  const [manualSubmissionAttempted, setManualSubmissionAttempted] = useState(false);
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
  const [previousManualReceivable, setPreviousManualReceivable] = useState<Receivable | null>(null);
  const [identicalSaleConfirmed, setIdenticalSaleConfirmed] = useState(false);

  const manualDraftValidationMessage = useMemo(
    () =>
      manualChargeDraftValidationMessage({
        amount: manualAmount,
        categoryId: manualCategoryId,
        description: manualDescription,
        dueDate: manualDueDate,
        guestName,
        guestPhone,
        payerType,
        selectedClientId: selectedClient?.id ?? null,
        today: todayInSaoPaulo(),
      }),
    [
      guestName,
      guestPhone,
      manualAmount,
      manualCategoryId,
      manualDescription,
      manualDueDate,
      payerType,
      selectedClient?.id,
    ],
  );

  const manualAttemptStorageKey = useMemo(
    () => manualChargeAttemptStorageKey(operatorId, conversation.id),
    [conversation.id, operatorId],
  );

  const applyManualAttempt = useCallback(
    (attempt: ManualChargeConversationAttempt) => {
      setManualAttemptId(attempt.id);
      setPreviousManualReceivable(attempt.previousReceivable);
      try {
        writeManualChargeAttemptRef(window.localStorage, manualAttemptStorageKey, {
          attemptId: attempt.id,
          operatorId,
          version: 2,
        });
      } catch {
        // The backend attempt remains recoverable by conversation even when storage is unavailable.
      }
      if (attempt.receivable) {
        setSelectedReceivable(attempt.receivable);
        setIntent(currentPix(attempt.receivable));
        setManualChargeCreated(true);
        setManualSubmissionAttempted(true);
      } else {
        setSelectedReceivable(null);
        setIntent(null);
        setManualChargeCreated(false);
        setManualSubmissionAttempted(false);
      }
    },
    [manualAttemptStorageKey, operatorId],
  );

  useEffect(() => {
    clearManualChargeAttemptRefsForOtherOperators(window.localStorage, operatorId);
    const reference = readManualChargeAttemptRef(window.localStorage, manualAttemptStorageKey);
    if (reference?.operatorId === operatorId) {
      setManualAttemptId(reference.attemptId);
      setMode('MANUAL');
    }
  }, [manualAttemptStorageKey, operatorId]);

  useEffect(() => {
    if (mode !== 'MANUAL') return;
    setManualAttemptHydrated(false);
    setLoading(true);
    setError('');
    void beginManualChargeConversationAttempt(conversation.id)
      .then(applyManualAttempt)
      .catch((cause) =>
        setError(cause instanceof Error ? cause.message : 'Falha ao recuperar a tentativa.'),
      )
      .finally(() => {
        setManualAttemptHydrated(true);
        setLoading(false);
      });
  }, [applyManualAttempt, conversation.id, mode]);

  useEffect(() => {
    function synchronizeManualAttempt(event: StorageEvent) {
      if (event.storageArea !== window.localStorage || event.key !== manualAttemptStorageKey)
        return;
      const reference = readManualChargeAttemptRef(window.localStorage, manualAttemptStorageKey);
      if (!reference || reference.operatorId !== operatorId) return;
      setManualAttemptId(reference.attemptId);
      setMode('MANUAL');
      void beginManualChargeConversationAttempt(conversation.id).then(applyManualAttempt);
    }

    window.addEventListener('storage', synchronizeManualAttempt);
    return () => window.removeEventListener('storage', synchronizeManualAttempt);
  }, [applyManualAttempt, conversation.id, manualAttemptStorageKey, operatorId]);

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

  async function startNewManualCharge() {
    if (!manualAttemptId || loading || manualChargeActionRef.current) return;
    if (
      !window.confirm(
        'Iniciar uma nova cobrança? A API verificará PIX e envios pendentes antes de autorizar.',
      )
    ) {
      return;
    }
    manualChargeActionRef.current = true;
    setLoading(true);
    setError('');
    try {
      const nextAttempt = await authorizeNextManualChargeConversationAttempt(
        manualAttemptId,
        'Operador confirmou explicitamente uma nova cobrança pela conversa.',
      );
      applyManualAttempt(nextAttempt);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'A tentativa atual ainda não permite iniciar outra cobrança.',
      );
      return;
    } finally {
      setLoading(false);
      manualChargeActionRef.current = false;
    }

    const nextPayerType: ManualPayerType = conversation.client ? 'REGISTERED_CLIENT' : 'GUEST';
    const nextClient = conversation.client ? selectedClient : null;
    setMode('MANUAL');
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
    setManualChargeCreated(false);
    setSelectedReceivable(null);
    setIntent(null);
    setPreview(null);
    setReviewing(false);
    setError('');
    setIdenticalSaleConfirmed(false);
  }

  async function discardManualDraft() {
    if (!manualAttemptId || loading || manualChargeActionRef.current) return;
    if (
      !window.confirm(
        'Descartar este rascunho ainda não criado? Esta ação será registrada e não cancela cobranças existentes.',
      )
    ) {
      return;
    }
    manualChargeActionRef.current = true;
    setLoading(true);
    setError('');
    try {
      const nextAttempt = await discardManualChargeConversationDraft(
        manualAttemptId,
        'Operador descartou explicitamente um rascunho comprovadamente anterior à criação.',
      );
      applyManualAttempt(nextAttempt);
      setManualDescription('');
      setManualAmount('');
      setManualDueDate(todayInSaoPaulo());
      setAdditionalMessage('');
      setIdenticalSaleConfirmed(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Não foi possível descartar o rascunho.');
    } finally {
      setLoading(false);
      manualChargeActionRef.current = false;
    }
  }

  async function submitConversationManualCharge() {
    if (manualChargeActionRef.current || loading) return;
    const amount = Number(manualAmount.replace(',', '.'));
    const description = manualDescription.trim();
    if (manualDraftValidationMessage) {
      setError(manualDraftValidationMessage);
      return;
    }

    manualChargeActionRef.current = true;
    setLoading(true);
    setError('');
    try {
      let attemptId = manualAttemptId;
      if (!attemptId) {
        const recoveredAttempt = await beginManualChargeConversationAttempt(conversation.id);
        applyManualAttempt(recoveredAttempt);
        attemptId = recoveredAttempt.id;
      }
      setManualSubmissionAttempted(true);
      if (identicalSaleConfirmed && previousManualReceivable) {
        await authorizeIdenticalManualChargeConversationAttempt(
          attemptId,
          'Operador confirmou venda nova e legítima com os mesmos dados da cobrança anterior.',
        );
      }
      const receivable = await createConversationManualCharge(attemptId, {
        amount,
        categoryId: manualCategoryId,
        description,
        dueDate: manualDueDate,
        payerType,
        ...(payerType === 'REGISTERED_CLIENT'
          ? { clientId: selectedClient!.id }
          : { payerName: guestName.trim(), payerPhone: guestPhone.trim() }),
      });
      setSelectedReceivable(receivable);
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
                    <strong>Contato avulso</strong>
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
              {previousManualReceivable ? (
                <div className="conversation-pix-created-summary conversation-pix-form-wide">
                  <strong>Cobrança anterior</strong>
                  <span>
                    {previousManualReceivable.description} ·{' '}
                    {formatCurrency(previousManualReceivable.amount)} · vence em{' '}
                    {formatDate(previousManualReceivable.dueDate)}
                  </span>
                  <label>
                    <input
                      checked={identicalSaleConfirmed}
                      disabled={manualSubmissionAttempted}
                      type="checkbox"
                      onChange={(event) => setIdenticalSaleConfirmed(event.target.checked)}
                    />
                    Confirmo que esta é uma nova venda legítima, mesmo se os dados forem idênticos.
                  </label>
                  <button
                    className="secondary-button"
                    type="button"
                    onClick={() => {
                      setSelectedReceivable(previousManualReceivable);
                      setIntent(currentPix(previousManualReceivable));
                      setMode('EXISTING');
                    }}
                  >
                    Reutilizar cobrança anterior
                  </button>
                </div>
              ) : null}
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
                disabled={
                  loading || !manualAttemptHydrated || Boolean(manualDraftValidationMessage)
                }
                onClick={() => void submitConversationManualCharge()}
              >
                {loading ? <Loader2 className="spin" size={17} /> : <FilePlus2 size={17} />}{' '}
                {manualSubmissionAttempted ? 'Recuperar cobrança' : 'Criar cobrança'}
              </button>
              {!manualAttemptHydrated ? (
                <p className="form-warning conversation-pix-form-wide" role="status">
                  Preparando a proteção contra cobranças duplicadas...
                </p>
              ) : manualDraftValidationMessage ? (
                <p className="form-warning conversation-pix-form-wide" role="status">
                  {manualDraftValidationMessage}
                </p>
              ) : !manualAttemptId ? (
                <p className="form-warning conversation-pix-form-wide" role="status">
                  A tentativa será recuperada com segurança ao criar a cobrança.
                </p>
              ) : null}
              {manualSubmissionAttempted ? (
                <div className="conversation-pix-form-wide">
                  <p className="form-warning" role="status">
                    Esta tentativa está vinculada ao rascunho salvo. Os dados ficam bloqueados até a
                    cobrança ser recuperada ou você iniciar uma nova cobrança explicitamente.
                  </p>
                  <button
                    className="secondary-button"
                    type="button"
                    onClick={() => void startNewManualCharge()}
                  >
                    Iniciar nova cobrança
                  </button>
                </div>
              ) : null}
              {!manualSubmissionAttempted ? (
                <button
                  className="secondary-button conversation-pix-form-wide"
                  type="button"
                  disabled={loading || !manualAttemptHydrated}
                  onClick={() => void discardManualDraft()}
                >
                  Descartar rascunho
                </button>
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
              <button
                className="secondary-button"
                type="button"
                onClick={() => void startNewManualCharge()}
              >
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
