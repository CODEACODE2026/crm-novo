'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  FileText,
  Image,
  RefreshCw,
  Search,
  ShieldCheck,
  UsersRound,
} from 'lucide-react';
import {
  createWhatsAppGroupsRealtimeEventSource,
  getWhatsAppGroup,
  listWhatsAppGroupMessages,
  listWhatsAppGroupConnections,
  listWhatsAppGroups,
  markWhatsAppGroupRead,
  updateWhatsAppGroupRetention,
  type WhatsAppGroupMessageView,
  type WhatsAppGroupMessagesPage,
  type WhatsAppGroupRetentionPolicy,
  type WhatsAppGroupSelfRole,
  type WhatsAppGroupView,
} from '../../lib/crm-api';

type GroupFilter = 'ALL' | 'ADMINISTERED' | 'PARTICIPATING';
const filters: Array<{ id: GroupFilter; label: string }> = [
  { id: 'ALL', label: 'Todos' },
  { id: 'ADMINISTERED', label: 'Administro' },
  { id: 'PARTICIPATING', label: 'Participo' },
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
    return true;
  });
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

  useEffect(() => {
    let active = true;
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
    const source = createWhatsAppGroupsRealtimeEventSource();
    const refresh = () => {
      void listWhatsAppGroupMessages(connectionId, selected.jid).then(setTimeline);
    };
    source.addEventListener('group.message.created', refresh);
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

  const visibleGroups = useMemo(
    () => filterWhatsAppGroups(groups, filter, search),
    [filter, groups, search],
  );

  return (
    <section
      className={`wg-shell${selected ? ' wg-has-selection' : ''}`}
      aria-label="Grupos WhatsApp"
    >
      <aside className="wg-list-panel">
        <div className="wg-toolbar">
          <div>
            <strong>Grupos WhatsApp</strong>
            <small>Somente leitura · sincronização manual</small>
          </div>
          <button
            className="wg-icon-button"
            type="button"
            onClick={() => void loadGroups(true)}
            aria-label="Atualizar grupos"
          >
            <RefreshCw size={18} />
          </button>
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
              {item.label}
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
            </header>
            <div className="wg-detail-body wg-timeline-layout">
              <section className="wg-overview wg-timeline" aria-label="Mensagens do grupo">
                <div className="wg-readonly-banner">
                  <ShieldCheck size={20} />
                  <span>
                    <strong>Timeline isolada</strong>Sem envio, automações comerciais ou vínculo com
                    clientes.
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
                    <GroupMessage key={message.id} message={message} />
                  ))}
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
                    Mídias não são baixadas; conteúdo temporário nunca ultrapassa a expiração
                    comprovada.
                  </small>
                </label>
              </section>
              <aside className="wg-participants">
                <h3>Informações</h3>
                <p>{selected.topic ?? 'Sem descrição'}</p>
                <small>
                  {roleLabels[selected.selfRole]} · {selected.participantCount} participantes
                </small>
                <h3>
                  <UsersRound size={18} /> Participantes
                </h3>
                {selected.participants.map((participant) => (
                  <div key={participant.jid} className="wg-participant">
                    <span className="wg-avatar wg-avatar-small">{participant.jid.slice(0, 1)}</span>
                    <span>
                      <strong>{participant.jid}</strong>
                      <small>
                        {participant.isSuperAdmin
                          ? 'Superadmin'
                          : participant.isAdmin
                            ? 'Administrador'
                            : 'Participante'}
                      </small>
                    </span>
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
    </section>
  );
}

function GroupMessage({ message }: { message: WhatsAppGroupMessageView }) {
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
          {message.type === 'IMAGE' ? <Image size={18} /> : <FileText size={18} />}
          <span>
            {mediaLabel}
            <small>Mídia sob demanda indisponível até contrato comprovado.</small>
          </span>
        </div>
      ) : null}
      {message.text ? <p>{message.text}</p> : null}
      <time>{new Date(message.occurredAt).toLocaleString('pt-BR')}</time>
    </article>
  );
}
