# REFERRAL_MANAGEMENT1_FIX4_PASS_LOCAL

## Escopo

O FIX4 fecha os bloqueios encontrados no gate adversarial do FIX3:

1. `referral_runtime_control` mantém o fence durável
   `CONTINGENCY → REPLAYING → NORMAL`;
2. hooks operacionais enfileiram enquanto o estado não é `NORMAL`, mesmo quando o processo já
   voltou ao runtime candidato;
3. produtores mantêm advisory lock transacional compartilhado e replay/transições usam o mesmo
   lock em modo exclusivo;
4. a drenagem vazia e a transição para `NORMAL` confirmam atomicamente;
5. mutações manuais permanecem bloqueadas durante `CONTINGENCY` e `REPLAYING`;
6. inspeção, replay, preflight e reconciliação histórica são JavaScript compilado executável pelo
   Node, sem `pnpm`, Corepack, `tsx`, esbuild, cache ou download no runtime;
7. o runbook usa somente os CLIs compilados e as engines Prisma seladas.

## Ordenação e impacto financeiro

O fence não serializa produtores entre si. Transações de Billing/Finance podem continuar em
paralelo usando o lock compartilhado. O replay aguarda o encerramento de todos os produtores porque
precisa do lock exclusivo. Assim, se a transação A reservar `sequence=1`, a transação B reservar e
confirmar `sequence=2` e A continuar aberta, o replay não consegue observar nem aplicar `2`; depois
do COMMIT de A, ambos estão visíveis e são aplicados em `1 → 2`.

Todos os entrypoints que podem gerar criação, qualificação ou cancelamento adquirem o fence antes de
locks de cliente, referência, recebível ou indicação. Isso preserva uma ordem única de locks e evita
inversão entre produtor e replay.

## PostgreSQL 12.22

- instalação limpa: 67/67 migrations;
- upgrade real: `SCHEMA_66_CONFIRMED → SCHEMA_67_CONFIRMED`;
- 31/31 provas direcionadas;
- journal revertido junto com falha da transação de origem;
- tentativa real de COMMIT invertido com replay bloqueado até o produtor anterior confirmar;
- qualificação recebida durante retorno ao candidato preservada no journal e aplicada após criação;
- produtor iniciado durante replay aguardou o fence e foi preservado antes da drenagem final;
- restart em `REPLAYING` retomou o evento pendente sem repetir os aplicados;
- falha intermediária manteve evento `PENDING`, incrementou tentativa e retomou após correção;
- dois replayers concorrentes não duplicaram indicação ou benefício;
- remoção simulada de objeto obrigatório retornou `INCOMPATIBLE_OR_PARTIAL`;
- mutação manual durante recuperação retornou `503 / REFERRAL_RECOVERY_IN_PROGRESS`.

## Workflow oficial

- audit de produção: nenhuma vulnerabilidade alta; cinco moderadas preexistentes;
- Prisma generate/validate: PASS;
- format, lint e typecheck: PASS;
- API: 2.158 testes;
- Web: 872 testes;
- Shared: 9 testes;
- builds API/Web/Shared: PASS;
- cinco avisos `<img>` preexistentes permaneceram fora do diff.

## Preservação

- migrations 1–66 permanecem byte a byte;
- somente a migration 67, ainda não publicada, foi revisada;
- Billing, Recovery, PIX, recebíveis, vencimentos, provedores, FORM_FIX1,
  CHAT_COMPOSER_UX1 e KiraGo foram preservados;
- nenhum push, PR, merge, deploy ou acesso à produção foi executado.

## Segurança operacional

- `61977f9` permanece proibido depois da confirmação do schema 67;
- COMMIT incerto mantém todos os runtimes parados até a inspeção estrutural compilada;
- schema parcial ou inspeção indisponível é STOP;
- `NORMAL` só é gravado sob fence exclusivo depois de comprovar backlog vazio;
- o runbook proíbe alteração manual do estado por SQL e benefício manual para contornar evento
  pendente.
