# Verificação das correções da revisão (commits 9a4c6b1..0324f5c)

Referência: `docs/reviews/2026-12-04-revisao-ondas-1-2.md` (itens numerados lá).
Verificado: typecheck, build, 148 testes e 15 evals verdes; `docker build` de api e web OK; worker sobe na imagem (`[worker] listening on queues ...`).
Itens ✔ foram confirmados diretamente no código.

**Placar:** 37 itens → ~22 corrigidos, ~13 parciais, 1 não corrigido (28), + regressões novas abaixo.

## A. Regressões introduzidas pelas correções (corrigir primeiro)
1. ✔ **/parse, /quick e OCR inline sem contexto RLS.** `transactions.ts:660` (`parseTransactionText(db, …)`), `:773`, `imports.ts:213` passam o pool `db` cru, sem `withUserContext`. Com o role `fin4ncy_app` (migration 0002, FORCE RLS + NOBYPASSRLS) as queries de conta/regras/categorias retornam vazio em silêncio. Hoje está latente só porque o app ainda conecta como owner. Fix: padrão `runDb` (transação curta com `set_config`) para cada acesso ao banco, LLM fora dela. Mesmo problema inverso em `receipt-ocr.ts:126-129`: `runDb` envolve `categorizeTransaction` inteiro (embedding + LLM dentro da transação).
2. ✔ **Loop infinito provável no extrato.** `apps/web/src/routes/transactions/+page.svelte:73-82`: o `$effect` lê `$virtualizer` e chama `setOptions`, que re-emite o store ⇒ `effect_update_depth_exceeded`. Fix: `untrack(() => get(virtualizer).setOptions(...))`. Adicionar teste de componente.
3. **Circuit breaker pode ficar aberto para sempre.** Se a sonda half-open for uma chamada do copiloto abortada pelo cliente, `copilot.ts:282-290,437-445` retorna sem `recordSuccess/recordFailure`; `halfOpenInFlight` não expira ⇒ tier `balanced` (inclui OCR) bloqueado até reiniciar. Fix: timeout para a sonda e liberar no abort.
4. **Copiloto salva mensagem vazia no abort** e, quando rate-limited, emite `error` e depois `done` com `message_id` nunca persistido (mensagem do usuário fica sem resposta).
5. **Outbox envia fila sem usuário definido.** `outbox.init()` (`app.svelte.ts:281`) roda `syncAll` antes de `me()`; o filtro por usuário (`outbox.svelte.ts:272`) é pulado com `activeUserId === null` ⇒ entradas do usuário A criadas na conta de B após reload. Fix: nunca sincronizar sem `activeUserId`.
6. **Outbox marca como falha permanente erros que são transitórios.** `outbox.svelte.ts:39` trata todo 4xx como permanente, inclusive 401, 408, 429 e 409 `IDEMPOTENCY_IN_PROGRESS`. Após sair do Demo / em `/login`, eventos `online`/`visibilitychange` enviam sem token ⇒ 401 ⇒ fila real marcada `failed`.
7. **Sessão expirada apaga a fila offline.** `handleAuthLost` (`app.svelte.ts:239`) chama `outbox.clear()`. Fix: limpar só no logout explícito; na expiração, manter entradas do usuário e sincronizar após novo login do mesmo usuário.
8. **Chaves de idempotência travadas.** Reserva `in_progress` não expira (crash ⇒ 409 por 24h) e chaves expiradas nunca são removidas (reuso ⇒ 409 permanente). Fix: TTL curto para `in_progress` (ex.: 60s) + limpeza/upsert de expiradas.

## B. Itens ainda parciais / não corrigidos
- ✔ **Item 28 (evals como gate) — NÃO CORRIGIDO.** O teste "real Postgres" (`evals.test.ts:756-769`) e o de cashflow (`lote3.test.ts:233`) retornam verde quando não há banco; `ci.yml` não tem serviço Postgres. O mock ainda ignora `where()`. Fix: serviço `postgres` (pgvector) no CI + `DATABASE_URL` de teste, falhar (não pular) se indisponível no CI, rodar migrations, conectar como `fin4ncy_app` nos testes de isolamento.
- **Item 10 (RLS) — PARCIAL.** O app não conecta como `fin4ncy_app` (sem senha, sem env/doc); `apps/api/src/infra/db/migrate.ts` (release_command) ainda usa `DATABASE_URL` — `DATABASE_MIGRATION_URL` só existe em `packages/db/src/migrate.ts`. `CREATE ROLE` na migration exige CREATEROLE (risco no Postgres gerenciado). Fix: migrator com `DATABASE_MIGRATION_URL` (owner) e app com role sem bypass; documentar provisionamento do role.
- ✔ **Item 19 — `parseDecimalToCents` errado para pt-BR.** `"1.234"` e `"R$ 1.234"` ⇒ 123 centavos (deveria ser 123400); `"12.345"` ⇒ 1235. Usado por OCR/parser/web ⇒ valores 1000× menores. Regra: ponto seguido de exatamente 3 dígitos (sem vírgula) é separador de milhar. Testes atuais consolidam o comportamento errado — corrigi-los.
- ✔ **Item 16 — import confirm ainda grava `occurred_on` em UTC** (`imports.ts:394`). Também: moeda vinda do draft em vez da conta, sem guard de conta arquivada. Budgets: mês corrente default usa America/Sao_Paulo fixo, não `users.timezone`; `2026-02-30` passa no regex e gera 500.
- **Deadlock possível:** PATCH/DELETE em pernas opostas da mesma transferência e transferências X→Y/Y→X travam linhas em ordem diferente. Fix: ordenar ids antes de `FOR UPDATE`/updates de saldo.
- **Item 15:** se a contraparte não existir/estiver deletada, a perna é editada sozinha — rejeitar.
- **Item 20:** OCR inline não captura erro ⇒ import_job fica `pending` e cliente recebe 500. Marcar `failed`.
- **Item 26:** `get_budget_status` lê `periodType` mas não usa (anual some fora do mês inicial; semanal comparado com mês).
- ✔ **Item 30 (service worker) — efetivamente NÃO CORRIGIDO.** `sw.js` é gerado mas nunca registrado (nenhum `virtual:pwa-register`/`pwaInfo` no layout). Além disso, o fallback de navegação aponta para `/`, que não está no precache (SSR adapter-node) ⇒ instalação falharia. Fix: registrar via `virtual:pwa-register` no `+layout.svelte` e usar fallback pré-renderizado (ex.: rota `/offline` prerender).
- **Item 33:** `failedCount` nunca exibido, sem ação de reenviar/descartar; nova conexão IndexedDB por operação sem `close()`.
- **Item 35:** paginação por botão (ok), mas sem `measureElement` (linhas com quebra se sobrepõem); busca/filtros só nas páginas carregadas (não usam `q`/`type`/`needs_review` do servidor); `refreshAllFromApi()` reseta para página 1 após cada criação.
- **Item 13:** limiter global continua antes do `requireAuth` (chave sempre IP; sem `fly-client-ip` todos caem em "unknown").
- **Item 6:** falta config do Redis de staging; apps renomeados `-stg` → `-staging` (recriar no Fly); documentar `CORS_ALLOWED_ORIGINS` de staging (refresh/logout agora retornam 403 sem ele).
- Menores: rules PATCH não valida kind da categoria; `bootstrap` ainda honra flag `fin4ncy:demo-mode` do localStorage em produção; Undo de recategorização apenas escondido quando original é null; sem seletor de mês no dashboard.

## Critérios de pronto (atualizados)
- Tudo de A corrigido com teste que reproduz o bug antes do fix.
- CI com Postgres real; testes de isolamento e cashflow **falham** se o banco não estiver disponível no CI.
- Teste de integração rodando como `fin4ncy_app` cobrindo /parse, /quick, import confirm e copiloto.
- `parseDecimalToCents` com tabela de casos pt-BR (`1.234`, `1.234,56`, `12,5`, `1,99`, `R$ 1.234`).
- SW registrado e verificado no build (DevTools → Application ou teste Playwright offline).
- Mesmos comandos de antes verdes + `docker build` dos dois Dockerfiles.
