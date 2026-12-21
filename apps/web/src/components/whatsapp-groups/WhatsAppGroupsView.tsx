'use client';

import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, RefreshCw, Search, ShieldCheck, UsersRound } from 'lucide-react';
import {
  getWhatsAppGroup,
  listWhatsAppGroupConnections,
  listWhatsAppGroups,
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
    try {
      setSelected(await getWhatsAppGroup(connectionId, group.jid));
    } catch {
      /* /group/list already provides the complete participant list. */
    }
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
            <div className="wg-detail-body">
              <section className="wg-overview">
                <div className="wg-readonly-banner">
                  <ShieldCheck size={20} />
                  <span>
                    <strong>Fundação read-only</strong>Mensagens, envios e administração entram em
                    fases futuras.
                  </span>
                </div>
                <h3>Informações</h3>
                <dl>
                  <div>
                    <dt>Seu papel</dt>
                    <dd>{roleLabels[selected.selfRole]}</dd>
                  </div>
                  <div>
                    <dt>Participantes</dt>
                    <dd>{selected.participantCount}</dd>
                  </div>
                  <div>
                    <dt>Tipo</dt>
                    <dd>
                      {selected.isAnnounce ? 'Somente administradores publicam' : 'Grupo aberto'}
                    </dd>
                  </div>
                  <div>
                    <dt>Descrição</dt>
                    <dd>{selected.topic ?? 'Sem descrição'}</dd>
                  </div>
                </dl>
                <label className="wg-retention">
                  Retenção futura
                  <select disabled defaultValue="DAYS_7">
                    <option value="REALTIME_ONLY">Somente tempo real</option>
                    <option value="HOURS_24">24 horas</option>
                    <option value="DAYS_7">7 dias</option>
                    <option value="DAYS_30">30 dias</option>
                    <option value="FULL_OPT_IN">Histórico completo (opt-in)</option>
                  </select>
                  <small>Política preparada; nenhuma mensagem é persistida nesta fase.</small>
                </label>
              </section>
              <aside className="wg-participants">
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
