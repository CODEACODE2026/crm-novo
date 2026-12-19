'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { Eye, EyeOff, KeyRound, X } from 'lucide-react';

interface AccountSecurityModalProps {
  busy: boolean;
  error: string;
  open: boolean;
  onClose: () => void;
  onSubmit: (payload: {
    currentPassword: string;
    newPassword: string;
    confirmation: string;
  }) => Promise<void>;
}

export function AccountSecurityModal({
  busy,
  error,
  open,
  onClose,
  onSubmit,
}: AccountSecurityModalProps) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);

  useEffect(() => {
    if (open) return;
    setCurrentPassword('');
    setNewPassword('');
    setConfirmation('');
    setShowPasswords(false);
  }, [open]);

  if (!open) return null;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await onSubmit({ currentPassword, newPassword, confirmation });
  }

  return (
    <div className="modal-backdrop account-password-backdrop" role="presentation">
      <section
        aria-labelledby="account-password-title"
        aria-modal="true"
        className="modal account-password-modal"
        role="dialog"
      >
        <header className="modal-header modal-header-with-icon">
          <span className="modal-title-icon" aria-hidden="true">
            <KeyRound size={18} />
          </span>
          <div>
            <h2 id="account-password-title">Alterar senha</h2>
            <p>A troca encerra todas as sessões e exige um novo login.</p>
          </div>
          <button
            aria-label="Fechar"
            className="icon-button"
            disabled={busy}
            type="button"
            onClick={onClose}
          >
            <X aria-hidden="true" size={17} />
          </button>
        </header>

        <form className="form-stack" onSubmit={(event) => void submit(event)}>
          <label className="field">
            <span>Senha atual</span>
            <input
              autoComplete="current-password"
              maxLength={128}
              required
              type={showPasswords ? 'text' : 'password'}
              value={currentPassword}
              onChange={(event) => setCurrentPassword(event.target.value)}
            />
          </label>
          <label className="field">
            <span>Nova senha</span>
            <input
              autoComplete="new-password"
              maxLength={128}
              minLength={12}
              required
              type={showPasswords ? 'text' : 'password'}
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
            />
            <small>Use ao menos 12 caracteres e no máximo 72 bytes em UTF-8.</small>
          </label>
          <label className="field">
            <span>Confirme a nova senha</span>
            <input
              autoComplete="new-password"
              maxLength={128}
              minLength={12}
              required
              type={showPasswords ? 'text' : 'password'}
              value={confirmation}
              onChange={(event) => setConfirmation(event.target.value)}
            />
          </label>

          <button
            className="account-password-visibility"
            type="button"
            onClick={() => setShowPasswords((visible) => !visible)}
          >
            {showPasswords ? (
              <EyeOff aria-hidden="true" size={16} />
            ) : (
              <Eye aria-hidden="true" size={16} />
            )}
            {showPasswords ? 'Ocultar senhas' : 'Mostrar senhas'}
          </button>

          {error ? (
            <div className="notice danger" role="alert">
              {error}
            </div>
          ) : null}

          <div className="modal-actions">
            <button className="secondary-button" disabled={busy} type="button" onClick={onClose}>
              Cancelar
            </button>
            <button className="primary-button" disabled={busy} type="submit">
              {busy ? 'Alterando...' : 'Alterar senha'}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
