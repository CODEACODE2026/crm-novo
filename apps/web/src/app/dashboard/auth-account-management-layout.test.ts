import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const dashboard = readFileSync(resolve(process.cwd(), 'src/app/dashboard/page.tsx'), 'utf8');
const shell = readFileSync(resolve(process.cwd(), 'src/components/ui/admin-shell.tsx'), 'utf8');
const modal = readFileSync(
  resolve(process.cwd(), 'src/components/auth/account-security-modal.tsx'),
  'utf8',
);
const api = readFileSync(resolve(process.cwd(), 'src/lib/crm-api.ts'), 'utf8');
const css = readFileSync(resolve(process.cwd(), 'src/app/globals.css'), 'utf8');

describe('AUTH_ACCOUNT_MANAGEMENT1 responsive account UI', () => {
  it('shows the real account identity and all required actions', () => {
    expect(shell).toContain('userEmail');
    expect(shell).toContain('Alterar senha');
    expect(shell).toContain('Sair do sistema');
    expect(shell).toContain('Sair de todos os dispositivos');
    expect(dashboard).toContain('userEmail={user?.email}');
  });

  it('uses password-manager semantics and never exposes environment controls', () => {
    expect(modal).toContain('autoComplete="current-password"');
    expect(modal).toContain('autoComplete="new-password"');
    expect(modal).toContain('maxLength={128}');
    expect(modal).not.toContain('.env');
    expect(modal).not.toContain('ADMIN_PASSWORD');
  });

  it('connects account actions to server endpoints and sensitive-state cleanup', () => {
    expect(api).toContain("'/auth/change-password'");
    expect(api).toContain("'/auth/logout-all'");
    expect(api).toContain("'/auth/logout'");
    expect(api).toContain('clearSensitiveSessionState()');
    expect(dashboard).toContain("window.location.replace('/login')");
  });

  it('renders the account menu and password dialog as mobile bottom sheets', () => {
    expect(css).toContain('@media (max-width: 680px)');
    expect(css).toContain('.account-menu {');
    expect(css).toContain('bottom: max(8px, env(safe-area-inset-bottom));');
    expect(css).toContain('.account-password-modal {');
    expect(css).toContain('max-height: calc(100dvh - 16px);');
  });
});
