import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  clearManualChargeAttemptRefsForOtherOperators,
  manualChargeDraftValidationMessage,
  manualChargeAttemptStorageKey,
  readManualChargeAttemptRef,
  type StoredManualChargeAttemptRef,
  writeManualChargeAttemptRef,
} from './ConversationPixModal';

const componentSource = readFileSync(join(__dirname, 'ConversationPixModal.tsx'), 'utf8');
const inboxSource = readFileSync(join(__dirname, 'WhatsAppInbox.tsx'), 'utf8');
const stylesSource = readFileSync(join(__dirname, '../../app/globals.css'), 'utf8');

describe('ConversationPixModal contract', () => {
  const validManualDraft = {
    amount: '10',
    categoryId: 'category-1',
    description: 'Ativação',
    dueDate: '2026-12-17',
    guestName: 'Contato avulso',
    guestPhone: '+55 (11) 99999-9999',
    payerType: 'GUEST' as const,
    selectedClientId: null,
    today: '2026-12-17',
  };

  it('accepts a complete guest draft without requiring clientId', () => {
    expect(manualChargeDraftValidationMessage(validManualDraft)).toBeNull();
  });

  it('accepts a registered client draft and explains every blocking validation', () => {
    expect(
      manualChargeDraftValidationMessage({
        ...validManualDraft,
        payerType: 'REGISTERED_CLIENT',
        selectedClientId: 'client-1',
      }),
    ).toBeNull();
    expect(manualChargeDraftValidationMessage({ ...validManualDraft, guestPhone: '123' })).toBe(
      'Informe um telefone válido para o pagador avulso.',
    );
    expect(manualChargeDraftValidationMessage({ ...validManualDraft, dueDate: '2026-12-16' })).toBe(
      'Informe um vencimento válido, igual ou posterior a hoje.',
    );
    expect(
      manualChargeDraftValidationMessage({
        ...validManualDraft,
        payerType: 'REGISTERED_CLIENT',
      }),
    ).toBe('Selecione um cliente cadastrado para continuar.');
  });

  it('retries the backend attempt on submit without inventing a frontend idempotency key', () => {
    expect(componentSource).toContain('if (!attemptId) {');
    expect(componentSource).toContain(
      'const recoveredAttempt = await beginManualChargeConversationAttempt(conversation.id)',
    );
    expect(componentSource).toContain('createConversationManualCharge(attemptId');
  });
  it('keeps generation, review and explicit send as separate actions', () => {
    expect(componentSource).toContain('async function preparePix()');
    expect(componentSource).toContain('async function reviewSend()');
    expect(componentSource).toContain('async function confirmSend()');
    expect(componentSource).toContain('Confirmar e enviar nesta conversa');
    expect(componentSource).toContain('requestIdRef.current ?? crypto.randomUUID()');
    expect(componentSource).toContain("result.errorMessage ?? 'O provedor não confirmou o envio.'");
  });

  it('selects the current conversation independently from the charge holder', () => {
    expect(componentSource).toContain('listClientOptions(term');
    expect(componentSource).toContain('listReceivables({ clientId: client.id');
    expect(componentSource).toContain('conversationId: conversation.id');
    expect(componentSource).toContain('Titular');
    expect(componentSource).toContain('Destinatário');
    expect(componentSource).not.toContain('updateClient(');
  });

  it('creates a manual charge separately from PIX generation and sending', () => {
    expect(componentSource).toContain('Criar cobrança avulsa');
    expect(componentSource).toContain('createConversationManualCharge');
    expect(componentSource).not.toContain('createManualCharge({');
    expect(componentSource).toContain('createConversationManualCharge(attemptId');
    expect(componentSource).toContain('createReceivablePix(');
    expect(componentSource).toContain('Cobrança criada e preservada');
    expect(componentSource).toContain("conversation.client ? 'REGISTERED_CLIENT' : 'GUEST'");
    expect(componentSource).toContain('Não cria cliente');
  });

  it('keeps the composer compact and exposes the PIX actions through one permanent button', () => {
    expect(inboxSource).toContain('label="Abrir opções de cobrança PIX"');
    expect(componentSource).toContain('Enviar cobrança existente');
    expect(componentSource).toContain('Criar cobrança avulsa');
    expect(stylesSource).toContain('.conversation-pix-mode-menu');
    expect(stylesSource).toContain('.conversation-pix-form-grid');
  });

  it('preserves drafts and closes the PIX flow when the selected conversation changes', () => {
    expect(inboxSource).toContain('pixModalConversationId === selectedConversation.id');
    expect(inboxSource).toContain('setDrafts((current) => ({');
    expect(componentSource).toContain('manualChargeAttemptStorageKey(operatorId, conversation.id)');
  });

  it('blocks legacy imports and paid charges and provides responsive modal styles', () => {
    expect(componentSource).toContain("item.sourceKind !== 'LEGACY_IMPORT'");
    expect(componentSource).toContain("item.displayStatus === 'PENDENTE'");
    expect(componentSource).toContain("item.displayStatus === 'VENCIDO'");
    expect(stylesSource).toContain('@media (max-width: 680px)');
    expect(stylesSource).toContain('.conversation-pix-modal');
  });

  it('resolves uncertain sends and requires an ephemeral authorization for intentional resend', () => {
    expect(componentSource).toContain('async function resolveUncertainSend()');
    expect(componentSource).toContain('Ainda desconhecido');
    expect(componentSource).toContain('Comprovadamente não enviado');
    expect(componentSource).toContain('preview.lastDispatch.canResolveNotSent');
    expect(componentSource).toContain('A ausência no histórico local não comprova ausência');
    expect(componentSource).toContain('perda de conexão mantêm o bloqueio');
    expect(componentSource).toContain('async function authorizeResend()');
    expect(componentSource).toContain('Reenviar PIX');
    expect(componentSource).toContain('resendAuthorization');
    expect(componentSource).toContain('Confirmar reenvio nesta conversa');
    expect(componentSource).toContain('requestIdRef.current = null');
  });

  it('persists only an opaque backend attempt reference and clears another operator', () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      get length() {
        return values.size;
      },
      key: (index: number) => [...values.keys()][index] ?? null,
      removeItem: (key: string) => values.delete(key),
      setItem: (key: string, value: string) => values.set(key, value),
    };
    const key = manualChargeAttemptStorageKey('operator-a', 'conversation-a');
    const reference: StoredManualChargeAttemptRef = {
      attemptId: '018f4f70-5042-7dc9-a63b-49c43fbe1234',
      operatorId: 'operator-a',
      version: 2,
    };

    writeManualChargeAttemptRef(storage, key, reference);
    writeManualChargeAttemptRef(
      storage,
      manualChargeAttemptStorageKey('operator-b', 'conversation-a'),
      { ...reference, operatorId: 'operator-b' },
    );

    expect(readManualChargeAttemptRef(storage, key)).toEqual(reference);
    expect(values.get(key)).not.toContain('amount');
    expect(values.get(key)).not.toContain('payer');
    clearManualChargeAttemptRefsForOtherOperators(storage, 'operator-a');
    expect(values.has(key)).toBe(true);
    expect(values.size).toBe(1);
    expect(componentSource).toContain("window.addEventListener('storage'");
    expect(componentSource).toContain('beginManualChargeConversationAttempt(conversation.id)');
    expect(componentSource).toContain('authorizeNextManualChargeConversationAttempt(');
    expect(componentSource).toContain('Iniciar nova cobrança');
    expect(componentSource).toContain('discardManualChargeConversationDraft(');
    expect(componentSource).toContain('Descartar rascunho');
    expect(componentSource).toContain('authorizeIdenticalManualChargeConversationAttempt(');
    expect(componentSource).toContain('Reutilizar cobrança anterior');
    expect(componentSource).toContain('nova venda legítima');
    expect(componentSource).toContain('disabled={manualSubmissionAttempted}');
  });
});
