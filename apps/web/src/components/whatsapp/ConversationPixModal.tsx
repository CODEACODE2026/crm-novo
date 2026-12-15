'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Loader2, QrCode, Search, X } from 'lucide-react';
import {
  createReceivablePix,
  authorizePaymentIntentWhatsAppResend,
  formatCurrency,
  formatDate,
  listClientOptions,
  listReceivables,
  previewPaymentIntentWhatsAppForConversation,
  previewReceivablePixReplacement,
  replaceReceivablePix,
  resolvePaymentIntentWhatsAppDispatch,
  sendPaymentIntentWhatsApp,
  type ClientOption,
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

export function ConversationPixModal({
  conversation,
  onClose,
  onSent,
}: {
  conversation: WhatsAppConversation;
  onClose: () => void;
  onSent: () => void;
}) {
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

  useEffect(() => {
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
  }, [search]);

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
    if (!selectedReceivable || !selectedClient) return;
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
          selectedClient.preferredPixProvider ?? undefined,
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
          <label className="field conversation-pix-search">
            <span>Pesquisar titular da cobrança</span>
            <div>
              <Search size={17} />
              <input
                value={search}
                placeholder="Nome, telefone ou código"
                onChange={(event) => setSearch(event.target.value)}
              />
            </div>
          </label>
          {clients.length ? (
            <div className="conversation-pix-client-results" role="listbox">
              {clients.map((client) => (
                <button key={client.id} type="button" onClick={() => void selectClient(client)}>
                  <strong>{client.name}</strong>
                  <span>
                    {client.reference} · {client.phoneNormalized}
                  </span>
                </button>
              ))}
            </div>
          ) : null}

          {selectedClient ? (
            <p className="conversation-pix-holder">
              <span>Titular</span>
              <strong>{selectedClient.name}</strong>
              <small>{selectedClient.reference}</small>
            </p>
          ) : null}

          {selectedClient ? (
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

          {selectedReceivable ? (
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
                    envio remoto.
                  </p>
                  <label className="field">
                    <span>Resultado verificado</span>
                    <select
                      value={resolution}
                      onChange={(event) => setResolution(event.target.value as typeof resolution)}
                    >
                      <option value="STILL_UNKNOWN">Ainda desconhecido</option>
                      <option value="CONFIRMED_SENT">Confirmado enviado</option>
                      <option value="CONFIRMED_NOT_SENT">Comprovadamente não enviado</option>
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
              {(preview.lastDispatch?.status === 'PENDING' ||
                preview.lastDispatch?.status === 'PROCESSING') &&
              !preview.lastDispatch.pendingAbandoned ? (
                <p className="form-warning" role="status">
                  Um envio está em processamento. Aguarde antes de resolver ou tentar novamente.
                </p>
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
