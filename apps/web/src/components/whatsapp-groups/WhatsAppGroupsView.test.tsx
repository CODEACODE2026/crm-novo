import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { filterWhatsAppGroups } from './WhatsAppGroupsView';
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
    expect(filterWhatsAppGroups(groups, 'ALL', 'campo')[0]?.name).toBe('Operação');
  });

  it('keeps sending/admin isolated and exposes retention with explicit media limitations', () => {
    const source = readFileSync(new URL('./WhatsAppGroupsView.tsx', import.meta.url), 'utf8');
    expect(source).toContain('Timeline isolada');
    expect(source).toContain('Somente tempo real');
    expect(source).toContain('24 horas');
    expect(source).toContain('7 dias');
    expect(source).toContain('30 dias');
    expect(source).toContain('Histórico completo (opt-in e quota)');
    expect(source).toContain('Mídia sob demanda indisponível até contrato comprovado.');
    expect(source).toContain('O histórico pode conter lacunas');
    expect(source).not.toContain('sendWhatsApp');
    expect(source).not.toContain('createClient');
    expect(source).not.toContain('PaymentIntent');
  });

  it('has a dedicated mobile list/detail transition', () => {
    const css = readFileSync(new URL('../../app/globals.css', import.meta.url), 'utf8');
    expect(css).toContain('@media (max-width: 760px)');
    expect(css).toContain('.wg-shell.wg-has-selection .wg-list-panel');
    expect(css).toContain('.wg-shell.wg-has-selection .wg-detail-panel');
  });
});
