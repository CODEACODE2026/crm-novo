import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { countWhatsAppGroups, filterWhatsAppGroups } from './WhatsAppGroupsView';
import type { WhatsAppGroupView } from '../../lib/crm-api';

const fixture = (overrides: Partial<WhatsAppGroupView>): WhatsAppGroupView => ({
  jid: '120363000001@g.us',
  name: 'Operação',
  ownerJid: null,
  topic: 'Equipe de campo',
  participants: [],
  participantCount: 3,
  selfRole: 'ADMIN',
  identityMatched: true,
  isAnnounce: false,
  isEphemeral: false,
  isLocked: false,
  disappearingTimer: null,
  ...overrides,
});

describe('WhatsAppGroupsView', () => {
  it('filters simulated API fixtures by exact role semantics and local search', () => {
    const groups = [
      fixture({ selfRole: 'ADMIN' }),
      fixture({ jid: '120363000002@g.us', name: 'Parceiros', selfRole: 'MEMBER' }),
      fixture({ jid: '120363000003@g.us', name: 'Sem identidade', selfRole: 'UNKNOWN' }),
    ];

    expect(filterWhatsAppGroups(groups, 'ADMINISTERED', '')).toHaveLength(1);
    expect(filterWhatsAppGroups(groups, 'PARTICIPATING', '')[0]?.name).toBe('Parceiros');
    expect(filterWhatsAppGroups(groups, 'UNKNOWN', '')[0]?.name).toBe('Sem identidade');
    expect(filterWhatsAppGroups(groups, 'ALL', 'campo')[0]?.name).toBe('Operação');
    expect(countWhatsAppGroups(groups)).toEqual({
      ALL: 3,
      ADMINISTERED: 1,
      PARTICIPATING: 1,
      UNKNOWN: 1,
    });
  });

  it('keeps messaging isolated and exposes guarded send, media and retention controls', () => {
    const source = readFileSync(new URL('./WhatsAppGroupsView.tsx', import.meta.url), 'utf8');
    expect(source).toContain('Mensageria isolada');
    expect(source).toContain('Somente tempo real');
    expect(source).toContain('24 horas');
    expect(source).toContain('7 dias');
    expect(source).toContain('30 dias');
    expect(source).toContain('Histórico completo (opt-in e quota)');
    expect(source).toContain('Resultado incerto não é reenviado automaticamente.');
    expect(source).toContain('Visualizar sob demanda');
    expect(source).toContain('Gravar áudio');
    expect(source).toContain('O histórico pode conter lacunas');
    expect(source).toContain('sendWhatsAppGroupMessage');
    expect(source).toContain('Criar grupo');
    expect(source).toContain('Administrar grupo');
    expect(source).toContain('Gerenciar participantes/admins');
    expect(source).toContain('Confirmo explicitamente esta ação destrutiva');
    expect(source).toContain('Consultar estado remoto');
    expect(source).toContain('Resultado incerto · não repetir');
    expect(source).not.toContain('sendWhatsAppMessage');
    expect(source).not.toContain('createClient');
    expect(source).not.toContain('PaymentIntent');
    expect(source).toContain('Participante não identificado');
    expect(source).toContain('Copiar identificador técnico completo');
    expect(source).toContain('Identidade pendente');
  });

  it('has a dedicated mobile list/detail transition', () => {
    const css = readFileSync(new URL('../../app/globals.css', import.meta.url), 'utf8');
    expect(css).toContain('@media (max-width: 760px)');
    expect(css).toContain('@container (min-width: 1200px)');
    expect(css).toContain('@container (max-width: 1199px)');
    expect(css).toContain('.wg-shell.wg-has-selection .wg-list-panel');
    expect(css).toContain('.wg-shell.wg-has-selection .wg-detail-panel');
    expect(css).toContain('.wg-shell * {\n  box-sizing: border-box;');
    expect(css).toContain('grid-template-columns: 32px 32px minmax(0, 1fr) 32px 32px;');
    expect(css).toContain('.wg-admin-dialog');
    expect(css).toContain('max-height: 92dvh;');
  });
});
