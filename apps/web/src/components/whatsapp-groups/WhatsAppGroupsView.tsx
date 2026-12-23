'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Camera,
  FileText,
  Image,
  Mic,
  Paperclip,
  RefreshCw,
  Reply,
  Search,
  Send,
  ShieldCheck,
  Smile,
  Square,
  UsersRound,
  UserPlus,
  Settings,
  LogOut,
  Copy,
  Info,
  X,
} from 'lucide-react';
import {
  createWhatsAppGroupsRealtimeEventSource,
  createWhatsAppGroup,
  administerWhatsAppGroup,
  reconcileWhatsAppGroupAdminOperation,
  getWhatsAppGroup,
  getWhatsAppGroupMediaUrl,
  getWhatsAppGroupsCapabilities,
  listWhatsAppGroupMessages,
  listWhatsAppGroupConnections,
  listWhatsAppGroups,
  markWhatsAppGroupRead,
  sendWhatsAppGroupMessage,
  updateWhatsAppGroupRetention,
  type WhatsAppGroupMessageView,
  type WhatsAppGroupMessagesPage,
  type WhatsAppGroupRetentionPolicy,
  type WhatsAppGroupSelfRole,
  type WhatsAppGroupView,
  type WhatsAppGroupsCapabilities,
  type WhatsAppGroupAdminOperation,
  ApiError,
} from '../../lib/crm-api';

type PendingAttachment = {
  type: 'IMAGE' | 'AUDIO' | 'VIDEO' | 'DOCUMENT' | 'STICKER';
  dataUrl: string;
  mimeType: string;
  fileName: string;
  ptt?: boolean;
};

type GroupFilter = 'ALL' | 'ADMINISTERED' | 'PARTICIPATING' | 'UNKNOWN';
const filters: Array<{ id: GroupFilter; label: string }> = [
  { id: 'ALL', label: 'Todos' },
  { id: 'ADMINISTERED', label: 'Administro' },
  { id: 'PARTICIPATING', label: 'Participo' },
  { id: 'UNKNOWN', label: 'Não identificados' },
];
const roleLabels: Record<WhatsAppGroupSelfRole, string> = {
  OWNER: 'Proprietário',
  SUPERADMIN: 'Superadmin',
  ADMIN: 'Administrador',
  MEMBER: 'Participante',
  UNKNOWN: 'Identidade não confirmada',
};

export function filterWhatsAppGroups(
  groups: WhatsAppGroupView[],
  filter: GroupFilter,
  search: string,
) {
  const needle = search.trim().toLocaleLowerCase('pt-BR');
  return groups.filter((group) => {
    const searchMatch =
      !needle ||
      group.name.toLocaleLowerCase('pt-BR').includes(needle) ||
      group.jid.toLocaleLowerCase('pt-BR').includes(needle) ||
      group.topic?.toLocaleLowerCase('pt-BR').includes(needle);
    if (!searchMatch) return false;
    if (filter === 'ADMINISTERED') return ['OWNER', 'SUPERADMIN', 'ADMIN'].includes(group.selfRole);
    if (filter === 'PARTICIPATING') return group.selfRole === 'MEMBER';
    if (filter === 'UNKNOWN') return group.selfRole === 'UNKNOWN';
    return true;
  });
}

export function countWhatsAppGroups(groups: WhatsAppGroupView[]) {
  return {
    ALL: groups.length,
    ADMINISTERED: groups.filter((group) =>
      ['OWNER', 'SUPERADMIN', 'ADMIN'].includes(group.selfRole),
    ).length,
    PARTICIPATING: groups.filter((group) => group.selfRole === 'MEMBER').length,
    UNKNOWN: groups.filter((group) => group.selfRole === 'UNKNOWN').length,
  } satisfies Record<GroupFilter, number>;
}

function maskedTechnicalId(jid: string) {
  const [local = '', domain = ''] = jid.split('@', 2);
  const masked =
    local.length > 8 ? `${local.slice(0, 4)}…${local.slice(-4)}` : `${local.slice(0, 2)}…`;
  return domain ? `${masked}@${domain}` : masked;
}

function GroupAvatar({ name }: { name: string }) {
  return (
    <span className="wg-avatar" aria-label={`Avatar indisponível de ${name}`}>
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
}

export function WhatsAppGroupsView() {
  const [connections, setConnections] = useState<
    Array<{ id: string; name: string; phone: string | null }>
  >([]);
  const [connectionId, setConnectionId] = useState('');
  const [groups, setGroups] = useState<WhatsAppGroupView[]>([]);
  const [selected, setSelected] = useState<WhatsAppGroupView | null>(null);
  const [filter, setFilter] = useState<GroupFilter>('ALL');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [timeline, setTimeline] = useState<WhatsAppGroupMessagesPage | null>(null);
  const [timelineLoading, setTimelineLoading] = useState(false);
  const [capabilities, setCapabilities] = useState<WhatsAppGroupsCapabilities | null>(null);
  const [draft, setDraft] = useState('');
  const [attachment, setAttachment] = useState<PendingAttachment | null>(null);
  const [replyTo, setReplyTo] = useState<WhatsAppGroupMessageView | null>(null);
  const [sendError, setSendError] = useState('');
  const [sending, setSending] = useState(false);
  const [recording, setRecording] = useState(false);
  const attachmentInput = useRef<HTMLInputElement>(null);
  const stickerInput = useRef<HTMLInputElement>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const recordingStream = useRef<MediaStream | null>(null);
  const recordingChunks = useRef<Blob[]>([]);
  const requestId = useRef<string | null>(null);
  const adminRequestId = useRef<string | null>(null);
  const [adminDialog, setAdminDialog] = useState<'create' | 'manage' | null>(null);
  const [adminTask, setAdminTask] = useState<
    'name' | 'description' | 'photo' | 'participants' | 'leave'
  >('name');
  const [adminName, setAdminName] = useState('');
  const [adminDescription, setAdminDescription] = useState('');
  const [adminPhones, setAdminPhones] = useState('');
  const [adminParticipantAction, setAdminParticipantAction] = useState<
    'add' | 'remove' | 'promote' | 'demote'
  >('add');
  const [adminPhoto, setAdminPhoto] = useState('');
  const [adminConfirmed, setAdminConfirmed] = useState(false);
  const [adminBusy, setAdminBusy] = useState(false);
  const [adminError, setAdminError] = useState('');
  const [uncertainOperation, setUncertainOperation] = useState<WhatsAppGroupAdminOperation | null>(
    null,
  );
  const [infoOpen, setInfoOpen] = useState(false);
  const [copiedParticipant, setCopiedParticipant] = useState('');
  const infoTrigger = useRef<HTMLButtonElement>(null);
  const infoClose = useRef<HTMLButtonElement>(null);
  const infoPanel = useRef<HTMLElement>(null);

  useEffect(() => {
    let active = true;
    void getWhatsAppGroupsCapabilities()
      .then((payload) => {
        if (active) setCapabilities(payload);
      })
      .catch(() => undefined);
    listWhatsAppGroupConnections()
      .then(({ items }) => {
        if (!active) return;
        setConnections(items);
        setConnectionId(items[0]?.id ?? '');
        if (!items.length) setLoading(false);
      })
      .catch((requestError) => {
        if (active)
          setError(
            requestError instanceof Error ? requestError.message : 'Falha ao carregar conexões.',
          );
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(
    () => () => {
      recordingStream.current?.getTracks().forEach((track) => track.stop());
    },
    [],
  );

  useEffect(() => {
    if (!infoOpen) return;
    infoClose.current?.focus();
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setInfoOpen(false);
        infoTrigger.current?.focus();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = [
        ...(infoPanel.current?.querySelectorAll<HTMLElement>(
          'button, a, input, select, textarea, [tabindex]:not([tabindex="-1"])',
        ) ?? []),
      ].filter((element) => !element.hasAttribute('disabled'));
      if (!focusable.length) return;
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [infoOpen]);

  async function loadGroups(refresh = false) {
    if (!connectionId) return;
    setLoading(true);
    setError('');
    try {
      const payload = await listWhatsAppGroups(connectionId, refresh);
      setGroups(payload.items);
      setSelected((current) => payload.items.find((item) => item.jid === current?.jid) ?? null);
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : 'Falha ao sincronizar grupos.',
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadGroups();
  }, [connectionId]);

  async function selectGroup(group: WhatsAppGroupView) {
    setSelected(group);
    setInfoOpen(false);
    setTimelineLoading(true);
    try {
      const [detail, page] = await Promise.all([
        getWhatsAppGroup(connectionId, group.jid),
        listWhatsAppGroupMessages(connectionId, group.jid),
      ]);
      setSelected(detail);
      setTimeline(page);
      void markWhatsAppGroupRead(connectionId, group.jid, page.items[0]?.id);
    } catch {
      /* /group/list already provides the complete participant list. */
    } finally {
      setTimelineLoading(false);
    }
  }

  useEffect(() => {
    if (!selected || typeof EventSource === 'undefined') return;
    const source = createWhatsAppGroupsRealtimeEventSource(connectionId);
    const refresh = () => {
      void listWhatsAppGroupMessages(connectionId, selected.jid).then(setTimeline);
    };
    source.addEventListener('group.message.created', refresh);
    source.addEventListener('group.message.updated', refresh);
    source.addEventListener('group.retention.updated', refresh);
    return () => source.close();
  }, [connectionId, selected?.jid]);

  async function loadOlder() {
    if (!selected || !timeline?.nextCursor) return;
    const page = await listWhatsAppGroupMessages(connectionId, selected.jid, timeline.nextCursor);
    setTimeline({ ...page, items: [...timeline.items, ...page.items] });
  }

  async function changeRetention(policy: WhatsAppGroupRetentionPolicy) {
    if (!selected) return;
    await updateWhatsAppGroupRetention(connectionId, selected.jid, policy);
    setTimeline((current) => (current ? { ...current, retention: policy } : current));
  }

  function changeDraft(value: string) {
    requestId.current = null;
    setDraft(value);
  }

  async function chooseFile(file: File, sticker = false) {
    const dataUrl = await fileDataUrl(file);
    const type = sticker
      ? 'STICKER'
      : file.type.startsWith('image/')
        ? 'IMAGE'
        : file.type.startsWith('audio/')
          ? 'AUDIO'
          : file.type.startsWith('video/')
            ? 'VIDEO'
            : 'DOCUMENT';
    requestId.current = null;
    setAttachment({ type, dataUrl, mimeType: file.type, fileName: file.name });
    setSendError('');
  }

  async function toggleRecording() {
    if (recording) {
      recorder.current?.stop();
      setRecording(false);
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setSendError('Gravação de áudio indisponível neste navegador.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      recordingStream.current = stream;
      recordingChunks.current = [];
      const next = new MediaRecorder(stream);
      recorder.current = next;
      next.ondataavailable = (event) => {
        if (event.data.size) recordingChunks.current.push(event.data);
      };
      next.onstop = () => {
        const blob = new Blob(recordingChunks.current, { type: next.mimeType || 'audio/webm' });
        recordingStream.current?.getTracks().forEach((track) => track.stop());
        recordingStream.current = null;
        void blobDataUrl(blob).then((dataUrl) => {
          requestId.current = null;
          setAttachment({
            type: 'AUDIO',
            dataUrl,
            mimeType: blob.type || 'audio/webm',
            fileName: 'audio-gravado.webm',
            ptt: true,
          });
        });
      };
      next.start();
      setRecording(true);
      setSendError('');
    } catch {
      setSendError('Não foi possível acessar o microfone.');
    }
  }

  async function submitMessage() {
    if (!selected || sending || (!draft.trim() && !attachment)) return;
    const nextRequestId = requestId.current ?? crypto.randomUUID();
    requestId.current = nextRequestId;
    setSending(true);
    setSendError('');
    try {
      await sendWhatsAppGroupMessage(selected.jid, {
        connectionId,
        requestId: nextRequestId,
        type: attachment?.type ?? 'TEXT',
        ...(draft.trim() ? { text: draft.trim() } : {}),
        ...(attachment
          ? {
              mediaDataUrl: attachment.dataUrl,
              mimeType: attachment.mimeType,
              fileName: attachment.fileName,
              ptt: attachment.ptt === true,
            }
          : {}),
        ...(replyTo ? { replyToMessageId: replyTo.id } : {}),
      });
      requestId.current = null;
      setDraft('');
      setAttachment(null);
      setReplyTo(null);
      setTimeline(await listWhatsAppGroupMessages(connectionId, selected.jid));
    } catch (requestError) {
      setSendError(
        requestError instanceof Error
          ? requestError.message
          : 'Falha no envio. O sistema não reenviará automaticamente.',
      );
    } finally {
      setSending(false);
    }
  }

  function changeAdminField(update: () => void) {
    adminRequestId.current = null;
    setUncertainOperation(null);
    setAdminError('');
    update();
  }

  function openCreate() {
    setAdminDialog('create');
    setAdminName('');
    setAdminPhones('');
    setAdminConfirmed(false);
    setAdminError('');
    setUncertainOperation(null);
    adminRequestId.current = null;
  }

  function openManage() {
    if (!selected) return;
    const canAdminister = ['OWNER', 'SUPERADMIN', 'ADMIN'].includes(selected.selfRole);
    setAdminDialog('manage');
    setAdminTask(
      canAdminister && capabilities?.administration.edit
        ? 'name'
        : canAdminister && capabilities?.administration.participants
          ? 'participants'
          : 'leave',
    );
    setAdminName(selected.name);
    setAdminDescription(selected.topic ?? '');
    setAdminPhones('');
    setAdminPhoto('');
    setAdminConfirmed(false);
    setAdminError('');
    setUncertainOperation(null);
    adminRequestId.current = null;
  }

  async function submitAdministration() {
    if (!connectionId || adminBusy) return;
    const nextRequestId = adminRequestId.current ?? crypto.randomUUID();
    adminRequestId.current = nextRequestId;
    const phones = adminPhones
      .split(/[\s,;]+/)
      .map((phone) => phone.trim())
      .filter(Boolean);
    setAdminBusy(true);
    setAdminError('');
    try {
      if (adminDialog === 'create') {
        await createWhatsAppGroup({
          connectionId,
          requestId: nextRequestId,
          name: adminName,
          participants: phones,
        });
      } else if (selected) {
        const common = { connectionId, requestId: nextRequestId };
        if (adminTask === 'name') {
          await administerWhatsAppGroup(selected.jid, 'name', { ...common, name: adminName });
        } else if (adminTask === 'description') {
          await administerWhatsAppGroup(selected.jid, 'description', {
            ...common,
            description: adminDescription,
          });
        } else if (adminTask === 'photo') {
          await administerWhatsAppGroup(selected.jid, 'photo', { ...common, image: adminPhoto });
        } else if (adminTask === 'participants') {
          await administerWhatsAppGroup(selected.jid, 'participants', {
            ...common,
            phones,
            action: adminParticipantAction,
            ...(['remove', 'demote'].includes(adminParticipantAction)
              ? { confirmed: adminConfirmed }
              : {}),
          });
        } else {
          await administerWhatsAppGroup(selected.jid, 'leave', {
            ...common,
            confirmed: adminConfirmed,
          });
        }
      }
      adminRequestId.current = null;
      setAdminDialog(null);
      await loadGroups(true);
    } catch (requestError) {
      if (
        requestError instanceof ApiError &&
        requestError.payload &&
        typeof requestError.payload === 'object'
      ) {
        const operation = (requestError.payload as { operation?: WhatsAppGroupAdminOperation })
          .operation;
        if (operation) setUncertainOperation(operation);
      }
      setAdminError(requestError instanceof Error ? requestError.message : 'Falha administrativa.');
    } finally {
      setAdminBusy(false);
    }
  }

  async function consultUncertainState() {
    if (!uncertainOperation) return;
    setAdminBusy(true);
    try {
      const result = await reconcileWhatsAppGroupAdminOperation(
        connectionId,
        uncertainOperation.id,
      );
      setUncertainOperation(result.operation);
      setAdminError(
        result.stateMatched
          ? 'Estado remoto confirmou a operação. As informações foram atualizadas.'
          : 'Estado consultado, mas o resultado continua incerto. Não repita a operação.',
      );
      if (result.stateMatched) await loadGroups(true);
    } catch (requestError) {
      setAdminError(
        requestError instanceof Error ? requestError.message : 'Falha ao consultar estado.',
      );
    } finally {
      setAdminBusy(false);
    }
  }

  const visibleGroups = useMemo(
    () => filterWhatsAppGroups(groups, filter, search),
    [filter, groups, search],
  );
  const groupCounts = useMemo(() => countWhatsAppGroups(groups), [groups]);
  const selectedCanAdminister = Boolean(
    selected && ['OWNER', 'SUPERADMIN', 'ADMIN'].includes(selected.selfRole),
  );

  return (
    <section
      className={`wg-shell${selected ? ' wg-has-selection' : ''}${infoOpen ? ' wg-info-open' : ''}`}
      aria-label="Grupos WhatsApp"
    >
      <aside className="wg-list-panel">
        <div className="wg-toolbar">
          <div>
            <strong>Grupos WhatsApp</strong>
            <small>
              {capabilities?.readOnly ? 'Envio bloqueado' : 'Envio controlado'} · sincronização
              manual
            </small>
          </div>
          <div className="wg-toolbar-actions">
            {capabilities?.administration.create ? (
              <button
                className="wg-icon-button"
                type="button"
                onClick={openCreate}
                aria-label="Criar grupo"
              >
                <UserPlus size={18} />
              </button>
            ) : null}
            <button
              className="wg-icon-button"
              type="button"
              onClick={() => void loadGroups(true)}
              aria-label="Atualizar grupos"
            >
              <RefreshCw size={18} />
            </button>
          </div>
        </div>
        <label className="wg-connection-label">
          Conexão
          <select value={connectionId} onChange={(event) => setConnectionId(event.target.value)}>
            {connections.map((connection) => (
              <option key={connection.id} value={connection.id}>
                {connection.name}
                {connection.phone ? ` · ${connection.phone}` : ''}
              </option>
            ))}
          </select>
        </label>
        <div className="wg-search">
          <Search size={17} />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Buscar grupo"
          />
        </div>
        <div className="wg-filters" role="tablist" aria-label="Filtrar grupos">
          {filters.map((item) => (
            <button
              key={item.id}
              type="button"
              className={filter === item.id ? 'is-active' : ''}
              onClick={() => setFilter(item.id)}
            >
              <span>{item.label}</span>
              <small>{groupCounts[item.id]}</small>
            </button>
          ))}
        </div>
        {error ? <p className="wg-error">{error}</p> : null}
        <div className="wg-groups">
          {loading ? <p className="wg-empty">Sincronizando grupos…</p> : null}
          {!loading && !visibleGroups.length ? (
            <p className="wg-empty">Nenhum grupo neste filtro.</p>
          ) : null}
          {visibleGroups.map((group) => (
            <button
              key={group.jid}
              type="button"
              className={`wg-group-row${selected?.jid === group.jid ? ' is-active' : ''}`}
              onClick={() => void selectGroup(group)}
            >
              <GroupAvatar name={group.name} />
              <span>
                <strong>{group.name}</strong>
                <small>
                  {group.participantCount} participantes · {roleLabels[group.selfRole]}
                </small>
              </span>
            </button>
          ))}
        </div>
      </aside>

      <main className="wg-detail-panel">
        {selected ? (
          <>
            <header className="wg-detail-header">
              <button className="wg-back" type="button" onClick={() => setSelected(null)}>
                <ArrowLeft size={18} /> Voltar
              </button>
              <GroupAvatar name={selected.name} />
              <div>
                <h2>{selected.name}</h2>
                <p>{selected.jid}</p>
              </div>
              <button
                ref={infoTrigger}
                className="wg-icon-button wg-info-trigger"
                type="button"
                onClick={() => setInfoOpen(true)}
                aria-controls="wg-group-info"
                aria-expanded={infoOpen}
                aria-label="Abrir informações e participantes"
              >
                <Info size={19} />
              </button>
            </header>
            <div className="wg-detail-body wg-timeline-layout">
              <section className="wg-overview wg-timeline" aria-label="Mensagens do grupo">
                <div className="wg-readonly-banner">
                  <ShieldCheck size={20} />
                  <span>
                    <strong>Mensageria isolada</strong>Envio e mídia obedecem capabilities locais;
                    sem automações comerciais ou vínculo com clientes.
                  </span>
                </div>
                {!timeline?.historyComplete ? (
                  <p className="wg-history-gap">
                    O histórico pode conter lacunas anteriores à captura ou durante períodos
                    offline. O KiraGo não possui API de histórico comprovada.
                  </p>
                ) : null}
                {timeline?.hasMore ? (
                  <button className="wg-load-older" type="button" onClick={() => void loadOlder()}>
                    Carregar mensagens anteriores
                  </button>
                ) : null}
                <div className="wg-message-list" aria-live="polite">
                  {timelineLoading ? <p className="wg-empty">Carregando timeline…</p> : null}
                  {!timelineLoading && !timeline?.items.length ? (
                    <p className="wg-empty">Nenhuma mensagem capturada nesta política.</p>
                  ) : null}
                  {[...(timeline?.items ?? [])].reverse().map((message) => (
                    <GroupMessage
                      key={message.id}
                      message={message}
                      connectionId={connectionId}
                      groupJid={selected.jid}
                      downloadEnabled={capabilities?.mediaOnDemand.enabled === true}
                      onReply={() => {
                        requestId.current = null;
                        setReplyTo(message);
                      }}
                    />
                  ))}
                </div>
                <div className="wg-composer" aria-label="Compositor de mensagem do grupo">
                  {replyTo ? (
                    <div className="wg-composer-reply">
                      <Reply size={16} />
                      <span>
                        <strong>Respondendo</strong>
                        {replyTo.text || replyTo.mediaFileName || replyTo.type}
                      </span>
                      <button
                        type="button"
                        onClick={() => setReplyTo(null)}
                        aria-label="Cancelar resposta"
                      >
                        <X size={16} />
                      </button>
                    </div>
                  ) : null}
                  {attachment ? (
                    <div className="wg-composer-attachment">
                      <FileText size={16} />
                      <span>{attachment.fileName}</span>
                      <button
                        type="button"
                        onClick={() => {
                          requestId.current = null;
                          setAttachment(null);
                        }}
                        aria-label="Remover anexo"
                      >
                        <X size={16} />
                      </button>
                    </div>
                  ) : null}
                  {sendError ? <p className="wg-composer-error">{sendError}</p> : null}
                  <div className="wg-composer-row">
                    <input
                      ref={attachmentInput}
                      type="file"
                      hidden
                      accept="image/jpeg,image/png,image/webp,image/gif,audio/*,video/mp4,video/webm,application/pdf,text/plain"
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (file) void chooseFile(file);
                        event.currentTarget.value = '';
                      }}
                    />
                    <input
                      ref={stickerInput}
                      type="file"
                      hidden
                      accept="image/webp"
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (file) void chooseFile(file, true);
                        event.currentTarget.value = '';
                      }}
                    />
                    <button
                      type="button"
                      disabled={!capabilities?.messaging.image.enabled}
                      onClick={() => attachmentInput.current?.click()}
                      aria-label="Anexar mídia ou documento"
                    >
                      <Paperclip size={19} />
                    </button>
                    <button
                      type="button"
                      disabled={!capabilities?.messaging.sticker.enabled}
                      onClick={() => stickerInput.current?.click()}
                      aria-label="Anexar figurinha"
                    >
                      <Smile size={19} />
                    </button>
                    <textarea
                      value={draft}
                      disabled={!capabilities?.messaging.text.enabled && !attachment}
                      onChange={(event) => changeDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' && !event.shiftKey) {
                          event.preventDefault();
                          void submitMessage();
                        }
                      }}
                      placeholder={
                        capabilities?.readOnly
                          ? 'Envio bloqueado pelas capabilities'
                          : attachment
                            ? 'Adicionar legenda'
                            : 'Digite uma mensagem'
                      }
                      rows={1}
                    />
                    <button
                      type="button"
                      disabled={!capabilities?.messaging.audio.enabled}
                      onClick={() => void toggleRecording()}
                      aria-label={recording ? 'Parar gravação' : 'Gravar áudio'}
                      className={recording ? 'is-recording' : ''}
                    >
                      {recording ? <Square size={18} /> : <Mic size={19} />}
                    </button>
                    <button
                      type="button"
                      className="wg-send-button"
                      disabled={sending || (!draft.trim() && !attachment)}
                      onClick={() => void submitMessage()}
                      aria-label="Enviar mensagem"
                    >
                      <Send size={19} />
                    </button>
                  </div>
                  <small>
                    Resultado incerto não é reenviado automaticamente. Replies de mídia ficam
                    bloqueados até contrato comprovado.
                  </small>
                </div>
                <label className="wg-retention">
                  Retenção deste grupo
                  <select
                    value={timeline?.retention ?? 'DAYS_7'}
                    onChange={(event) =>
                      void changeRetention(event.target.value as WhatsAppGroupRetentionPolicy)
                    }
                  >
                    <option value="REALTIME_ONLY">Somente tempo real</option>
                    <option value="HOURS_24">24 horas</option>
                    <option value="DAYS_7">7 dias</option>
                    <option value="DAYS_30">30 dias</option>
                    <option value="FULL">Histórico completo (opt-in e quota)</option>
                  </select>
                  <small>
                    Mídias ficam apenas em cache privado temporário; conteúdo temporário nunca
                    ultrapassa a expiração comprovada.
                  </small>
                </label>
              </section>
              <button
                className="wg-info-backdrop"
                type="button"
                tabIndex={infoOpen ? 0 : -1}
                aria-label="Fechar informações"
                onClick={() => {
                  setInfoOpen(false);
                  infoTrigger.current?.focus();
                }}
              />
              <aside
                ref={infoPanel}
                id="wg-group-info"
                className="wg-participants"
                aria-label="Informações e participantes do grupo"
              >
                <div className="wg-info-heading">
                  <h3>Informações</h3>
                  <button
                    ref={infoClose}
                    className="wg-info-close"
                    type="button"
                    onClick={() => {
                      setInfoOpen(false);
                      infoTrigger.current?.focus();
                    }}
                    aria-label="Fechar informações"
                  >
                    <X size={18} />
                  </button>
                </div>
                <p>{selected.topic ?? 'Sem descrição'}</p>
                {selected.selfRole === 'UNKNOWN' ? (
                  <p className="wg-identity-pending" role="status">
                    Identidade pendente: nenhuma permissão administrativa foi concedida.
                  </p>
                ) : null}
                <small>
                  {roleLabels[selected.selfRole]} · {selected.participantCount} participantes
                </small>
                {(selectedCanAdminister && capabilities?.administration.edit) ||
                (selectedCanAdminister && capabilities?.administration.participants) ||
                capabilities?.administration.leave ? (
                  <button className="wg-admin-open" type="button" onClick={openManage}>
                    <Settings size={16} /> Administrar grupo
                  </button>
                ) : null}
                <h3>
                  <UsersRound size={18} /> Participantes
                </h3>
                {selected.participants.map((participant) => (
                  <div key={participant.jid} className="wg-participant">
                    <span className="wg-avatar wg-avatar-small">
                      {(participant.displayName ?? '?').slice(0, 1).toUpperCase()}
                    </span>
                    <span className="wg-participant-copy">
                      <strong>{participant.displayName ?? 'Participante não identificado'}</strong>
                      <small>
                        {participant.isSuperAdmin
                          ? 'Superadmin'
                          : participant.isAdmin
                            ? 'Administrador'
                            : 'Participante'}
                      </small>
                      <small className="wg-technical-id">
                        {maskedTechnicalId(participant.jid)}
                      </small>
                    </span>
                    <button
                      type="button"
                      className="wg-copy-id"
                      onClick={() => {
                        void navigator.clipboard
                          .writeText(participant.jid)
                          .then(() => {
                            setCopiedParticipant(participant.jid);
                            window.setTimeout(() => setCopiedParticipant(''), 1500);
                          })
                          .catch(() => undefined);
                      }}
                      aria-label="Copiar identificador técnico completo"
                    >
                      {copiedParticipant === participant.jid ? (
                        <Check size={15} />
                      ) : (
                        <Copy size={15} />
                      )}
                    </button>
                  </div>
                ))}
              </aside>
            </div>
          </>
        ) : (
          <div className="wg-placeholder">
            <UsersRound size={46} />
            <h2>Selecione um grupo</h2>
            <p>Consulte detalhes e participantes sem misturar grupos ao atendimento individual.</p>
          </div>
        )}
      </main>
      {adminDialog ? (
        <div className="wg-admin-backdrop" role="presentation">
          <section
            className="wg-admin-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={adminDialog === 'create' ? 'Criar grupo' : 'Administrar grupo'}
          >
            <header>
              <div>
                <strong>
                  {adminDialog === 'create' ? 'Criar grupo' : `Administrar ${selected?.name ?? ''}`}
                </strong>
                <small>Operações remotas são auditadas e nunca repetidas automaticamente.</small>
              </div>
              <button
                type="button"
                onClick={() => setAdminDialog(null)}
                aria-label="Fechar administração"
              >
                <X size={18} />
              </button>
            </header>
            {adminDialog === 'manage' ? (
              <label>
                Operação
                <select
                  value={adminTask}
                  onChange={(event) =>
                    changeAdminField(() => {
                      setAdminTask(event.target.value as typeof adminTask);
                      setAdminConfirmed(false);
                    })
                  }
                >
                  {selectedCanAdminister && capabilities?.administration.edit ? (
                    <>
                      <option value="name">Alterar nome</option>
                      <option value="description">Alterar descrição</option>
                      <option value="photo">Alterar foto JPEG</option>
                    </>
                  ) : null}
                  {selectedCanAdminister && capabilities?.administration.participants ? (
                    <option value="participants">Gerenciar participantes/admins</option>
                  ) : null}
                  {capabilities?.administration.leave ? (
                    <option value="leave">Sair do grupo</option>
                  ) : null}
                </select>
              </label>
            ) : null}
            {adminDialog === 'create' || adminTask === 'name' ? (
              <label>
                Nome
                <input
                  value={adminName}
                  maxLength={100}
                  onChange={(event) => changeAdminField(() => setAdminName(event.target.value))}
                />
              </label>
            ) : null}
            {adminTask === 'description' && adminDialog === 'manage' ? (
              <label>
                Descrição
                <textarea
                  value={adminDescription}
                  maxLength={2048}
                  rows={4}
                  onChange={(event) =>
                    changeAdminField(() => setAdminDescription(event.target.value))
                  }
                />
              </label>
            ) : null}
            {adminTask === 'photo' && adminDialog === 'manage' ? (
              <label className="wg-admin-file">
                <Camera size={18} /> Foto JPEG
                <input
                  type="file"
                  accept="image/jpeg"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (!file) return;
                    void fileDataUrl(file).then((dataUrl) =>
                      changeAdminField(() => setAdminPhoto(dataUrl)),
                    );
                  }}
                />
                <small>
                  {adminPhoto
                    ? 'JPEG preparado para envio.'
                    : 'Selecione uma imagem JPEG de até 5 MB.'}
                </small>
              </label>
            ) : null}
            {adminDialog === 'create' || adminTask === 'participants' ? (
              <label>
                {adminDialog === 'create' ? 'Participantes' : 'Telefones alvo'}
                <textarea
                  value={adminPhones}
                  rows={3}
                  placeholder="Um telefone por linha"
                  onChange={(event) => changeAdminField(() => setAdminPhones(event.target.value))}
                />
              </label>
            ) : null}
            {adminTask === 'participants' && adminDialog === 'manage' ? (
              <label>
                Ação
                <select
                  value={adminParticipantAction}
                  onChange={(event) =>
                    changeAdminField(() => {
                      setAdminParticipantAction(
                        event.target.value as typeof adminParticipantAction,
                      );
                      setAdminConfirmed(false);
                    })
                  }
                >
                  <option value="add">Adicionar</option>
                  <option value="remove">Remover</option>
                  <option value="promote">Promover a admin</option>
                  <option value="demote">Rebaixar admin</option>
                </select>
              </label>
            ) : null}
            {adminDialog === 'manage' &&
            ((adminTask === 'participants' &&
              ['remove', 'demote'].includes(adminParticipantAction)) ||
              adminTask === 'leave') ? (
              <label className="wg-admin-confirm">
                <input
                  type="checkbox"
                  checked={adminConfirmed}
                  onChange={(event) => setAdminConfirmed(event.target.checked)}
                />
                Confirmo explicitamente esta ação destrutiva e revisei o grupo e os alvos.
              </label>
            ) : null}
            {adminTask === 'leave' && adminDialog === 'manage' ? (
              <p className="wg-admin-danger">
                <LogOut size={17} /> A conexão deixará de participar deste grupo.
              </p>
            ) : null}
            {adminError ? <p className="wg-composer-error">{adminError}</p> : null}
            {uncertainOperation ? (
              <div className="wg-admin-uncertain">
                <strong>Resultado incerto · não repetir</strong>
                <small>Operação {uncertainOperation.id}</small>
                <button
                  type="button"
                  disabled={adminBusy}
                  onClick={() => void consultUncertainState()}
                >
                  Consultar estado remoto
                </button>
              </div>
            ) : null}
            <footer>
              <button type="button" onClick={() => setAdminDialog(null)}>
                Cancelar
              </button>
              <button
                type="button"
                className="wg-admin-primary"
                disabled={
                  adminBusy ||
                  Boolean(uncertainOperation) ||
                  (adminDialog === 'manage' && adminTask === 'leave' && !adminConfirmed) ||
                  (adminDialog === 'manage' &&
                    adminTask === 'participants' &&
                    ['remove', 'demote'].includes(adminParticipantAction) &&
                    !adminConfirmed)
                }
                onClick={() => void submitAdministration()}
              >
                {adminBusy
                  ? 'Processando…'
                  : adminDialog === 'create'
                    ? 'Criar grupo'
                    : 'Confirmar operação'}
              </button>
            </footer>
          </section>
        </div>
      ) : null}
    </section>
  );
}

function GroupMessage({
  message,
  connectionId,
  groupJid,
  downloadEnabled,
  onReply,
}: {
  message: WhatsAppGroupMessageView;
  connectionId: string;
  groupJid: string;
  downloadEnabled: boolean;
  onReply: () => void;
}) {
  const [mediaUrl, setMediaUrl] = useState('');
  const mediaLabel = (
    {
      IMAGE: 'Imagem',
      AUDIO: 'Áudio',
      VIDEO: 'Vídeo',
      DOCUMENT: 'Documento',
      STICKER: 'Figurinha',
    } as Record<string, string>
  )[message.type];
  return (
    <article className={`wg-message ${message.direction === 'OUTBOUND' ? 'is-outbound' : ''}`}>
      <strong>
        {message.participantName ??
          message.participantJid ??
          (message.direction === 'OUTBOUND' ? 'Você' : 'Participante')}
      </strong>
      {message.quotedText ? <blockquote>{message.quotedText}</blockquote> : null}
      {mediaLabel ? (
        <div className="wg-media-placeholder">
          {mediaUrl && message.type === 'IMAGE' ? (
            // Authenticated, short-lived media is intentionally not routed through Next Image.
            // eslint-disable-next-line @next/next/no-img-element
            <img src={mediaUrl} alt={message.text || 'Imagem do grupo'} />
          ) : null}
          {mediaUrl && message.type === 'STICKER' ? (
            // Authenticated, short-lived media is intentionally not routed through Next Image.
            // eslint-disable-next-line @next/next/no-img-element
            <img src={mediaUrl} alt="Figurinha do grupo" />
          ) : null}
          {mediaUrl && message.type === 'VIDEO' ? (
            <video src={mediaUrl} controls preload="metadata" />
          ) : null}
          {mediaUrl && message.type === 'AUDIO' ? (
            <audio src={mediaUrl} controls preload="metadata" />
          ) : null}
          {!mediaUrl ? (
            message.type === 'IMAGE' ? (
              <Image size={18} />
            ) : (
              <FileText size={18} />
            )
          ) : null}
          <span>
            {mediaLabel}
            {mediaUrl && message.type === 'DOCUMENT' ? (
              <a href={mediaUrl} download={message.mediaFileName || 'documento'}>
                Baixar documento
              </a>
            ) : null}
            {!mediaUrl ? (
              <button
                type="button"
                disabled={!downloadEnabled || !message.mediaAvailable}
                onClick={() =>
                  setMediaUrl(getWhatsAppGroupMediaUrl(connectionId, groupJid, message.id))
                }
              >
                {downloadEnabled && message.mediaAvailable
                  ? 'Visualizar sob demanda'
                  : 'Mídia privada indisponível'}
              </button>
            ) : null}
          </span>
        </div>
      ) : null}
      {message.text ? <p>{message.text}</p> : null}
      <footer>
        <button type="button" onClick={onReply} aria-label="Responder mensagem">
          <Reply size={13} />
        </button>
        {message.sendStatus ? <small>{sendStatusLabel(message.sendStatus)}</small> : null}
        <time>{new Date(message.occurredAt).toLocaleString('pt-BR')}</time>
      </footer>
    </article>
  );
}

function sendStatusLabel(status: NonNullable<WhatsAppGroupMessageView['sendStatus']>) {
  if (status === 'SENT') return 'Enviada';
  if (status === 'FAILED') return 'Falhou';
  if (status === 'UNCERTAIN') return 'Resultado incerto · não reenviar';
  return 'Preparando';
}

function fileDataUrl(file: File) {
  return blobDataUrl(file);
}

function blobDataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Arquivo nao foi convertido para Data URL.'));
    };
    reader.onerror = () => reject(reader.error ?? new Error('Falha ao ler arquivo.'));
    reader.readAsDataURL(blob);
  });
}
