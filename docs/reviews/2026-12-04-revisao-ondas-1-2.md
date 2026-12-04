# Revisão das Ondas 1 e 2 — correções obrigatórias antes da Fase 3

Base revisada: commit `d40d7ab` (Fase 2). Typecheck, build, 76 testes e 14 evals passam, mas há bloqueadores.
Itens marcados ✔ foram verificados diretamente no código. Corrigir em lotes, na ordem abaixo, com teste para cada correção.

## Lote 1 — Bloqueadores de deploy
1. ✔ **Worker nunca inicia.** `apps/api/src/infra/queue/worker.ts` só importa `worker/index.ts`; o guard `isDirectEntry` (`worker/index.ts:173-177`) compara `import.meta.url` com `argv[1]` e nunca casa. Fix: chamar `startWorker()` + handlers de sinal explicitamente no entrypoint (ou apontar `[processes].worker` para `dist/worker/index.js`). Mesmo problema afeta `dev:worker`.
2. ✔ **pnpm desalinhado.** `package.json` fixa `pnpm@10.27.0`; `apps/api/Dockerfile:8` (e `apps/web/Dockerfile`) usam `corepack prepare pnpm@9`; `.github/workflows/ci.yml:24` e `deploy.yml:29` usam `version: 9`. `pnpm deploy` falha com `ERR_PNPM_DEPLOY_NONINJECTED_WORKSPACE`. Fix: alinhar para 10.27.0, remover `version:` do action-setup, usar `deploy --legacy` ou `.npmrc` com `inject-workspace-packages=true`.
3. ✔ **JWT secret com default público** (`apps/api/src/config/env.ts:25-28`). Fix: obrigatório em `NODE_ENV=production`, rejeitar o valor default. Idem `DATABASE_URL` (fallback localhost em `env.ts` e `packages/db/src/client.ts`).
4. **Produtores de fila só leem `REDIS_URL`** (`worker/queues.ts:27-47`), mas `fly.toml` define `REDIS_HOST/PORT` → enqueue retorna cedo, import_jobs ficam `pending` para sempre. Fix: mesmo fallback que `worker/index.ts:26-31`.
5. **`AI_MOCK_MODE` default `true`** (`env.ts:37-40`) e não sobrescrito no fly.toml. Fix: default `false` em produção / setar no fly.toml.
6. **Staging usa config e Redis de produção** (`deploy.yml:50-63`). Fix: `fly.staging.toml`, Redis de staging, `ORIGIN` correto no web.
7. **Deploy não depende do CI completo** (`deploy.yml` sem build nem evals). Fixar `setup-flyctl` em versão.
8. Médios: adicionar `.dockerignore`; Fly health check em `/health/live` (Redis fora não deve derrubar a API); usar `DATABASE_SSL` em `createDb`; `maxmemory` do Redis com folga para fork do AOF.

## Lote 2 — Isolamento entre usuários / segurança
9. ✔ **IDs estrangeiros sem checagem de dono.** `routes/imports.ts:329-395` (confirm): `body.account_id`/`draft.account_id`/`category_id` usados direto, inclusive no `UPDATE accounts SET cached_balance_cents ... WHERE id = accountId` sem `user_id`. Também: `transactions.ts:393` (`category_id`), `:456-460` (`tag_ids`), `budgets.ts:207`, `categorization-rules.ts:188-203,340-347`. Fix: validar cada ID contra `user_id` + `deleted_at IS NULL` (+ compatibilidade kind/type da categoria); idealmente FKs compostas `(id, user_id)`.
10. ✔ **RLS sem efeito.** `0000_init.sql:417` e `0001_*.sql:80` usam só `ENABLE`; app conecta como dono. Fix: `FORCE ROW LEVEL SECURITY` + role de app separado (não-owner, sem BYPASSRLS) distinto do migrator.
11. **Corrida na rotação de refresh token** (`routes/auth.ts:295-352`). Fix: `UPDATE ... WHERE id=$1 AND revoked_at IS NULL RETURNING`; 0 linhas ⇒ reuso. Logout deve revogar a família.
12. **Idempotency check-then-act** (`middleware/idempotency.ts:25-75`). Fix: reservar chave (status `in_progress`) antes do handler, 409 `IDEMPOTENCY_IN_PROGRESS`; header obrigatório em POST /transactions e /quick (400 se ausente); preencher `transactions.idempotency_key`. Import confirm: `FOR UPDATE` + checagem de status.
13. Menores: rate limit (confiar só em `fly-client-ip`, chave por usuário após auth), login com hash dummy para usuário inexistente, validação Origin/Referer em `/auth/refresh` e `/auth/logout`, limitar `x-request-id`.

## Lote 3 — Correção financeira
14. **DELETE/PATCH concorrentes alteram saldo 2x** (`transactions.ts:846-953`). Fix: `SELECT ... FOR UPDATE`, `isNull(deletedAt)` no UPDATE, ajustar saldo só se `returning()` trouxe linha.
15. **PATCH em perna de transferência quebra o par** (`transactions.ts:855-886`). Fix: atualizar contraparte e os dois saldos na mesma transação, ou rejeitar.
16. **`occurred_on` em UTC** (`transactions.ts:274,705,868`; `budgets.ts:48-51,108`; `analytics.ts`). Fix: usar `users.timezone` (America/Sao_Paulo). Normalizar `period_start` para dia 1; validar `month`; `date_to` inclusivo.
17. ✔ **`/analytics/cashflow` quebra** (`analytics.ts:238-249`): `date_trunc(${granularity}, ...)` vira placeholders distintos em SELECT/GROUP BY/ORDER BY ⇒ erro 42803. Fix: mapear enum para literal (`sql.raw`) ou `GROUP BY 1 ORDER BY 1`. Adicionar teste de integração com Postgres real.
18. **Excluir conta deixa transações contando** (`accounts.ts:299-305`). Fix: bloquear delete com transações (spec). Excluir categoria pai: rejeitar com filhos ativos.
19. Menores: moeda da transação deve vir da conta; N+1 em GET /budgets; PATCH /budgets devolve spent 0; transações em conta arquivada; `parseDecimalToCents` inconsistente ("1,234" vs "1.234", trunca em vez de arredondar).

## Lote 4 — IA
20. ✔ **Rascunhos fictícios em falha de provedor.** `modules/ai/receipt-ocr.ts:176-180` ("Supermercado Central R$124,90") e `multimodal-parser.ts:476-509` ("Paguei 45,90 no iFood"). Fix: estado `failed`/rascunho vazio com `needs_review`; nunca inventar valores fora do modo mock explícito.
21. **Embeddings com textos diferentes na escrita e na busca** (`transactions.ts` ~1061 vs `semantic-memory.ts:45-49`); fallback silencioso para hash vector misturando espaços. Fix: `buildEmbeddingText` único, lançar erro no provedor (deixar BullMQ retentar), filtrar por `embedding_model`.
22. **Loop LLM do copiloto dentro de `db.transaction`** (`ai-copilot.ts:317`; também `imports.ts:169-192`, `worker/index.ts:100`, /parse, /quick). Fix: LLM fora da transação; transações curtas para tools e persistência; schemas `.uuid()` em `copilot-tools.ts:181,192`.
23. ✔ **Histórico carrega as 20 mensagens mais antigas** (`ai-copilot.ts:268-269`). Fix: `desc` + `limit` e reverter.
24. **Citações tautológicas** (`copilot.ts:120-141,330-333`) e tool results sem redação de PII (`copilot.ts:355`). Fix: validar UUIDs citados no texto contra resultados reais; redigir PII; delimitar conteúdo de usuário no prompt.
25. **SSE:** `done.message_id` ≠ id persistido; `done` antes de persistir; abort do cliente não cancela o fetch do LLM; resposta rate-limited salva como mensagem.
26. **`get_budget_status` ignora período** (`copilot-tools.ts:490-499`).
27. **Circuit breaker:** half-open deixa tudo passar; categorizer/embeddings/STT fora do breaker. Rate limit em parse/OCR; `max_tokens` nas chamadas; limite de tamanho/MIME no áudio; `bodyLimit` em uploads.
28. **Evals tautológicos** (`evals.test.ts:298-337` ignora `where()`). Fix: testes de isolamento contra Postgres real (testcontainers ou serviço no CI) que falhem se `eq(userId)` for removido.
29. BullMQ: worker de OCR alterna `failed`/`processing` em retries — marcar `failed` só na tentativa final.

## Lote 5 — Frontend
30. **Sem service worker** — adicionar `@vite-pwa/sveltekit` com precache do app shell.
31. **Logout não limpa outbox** (`app.svelte.ts:339-357`) — `await outbox.clear()` e marcar entradas com `user_id`.
32. **Modo demo apaga fila real** (`app.svelte.ts:222-224,456-457`).
33. **Outbox não drena sozinho / 4xx retenta para sempre** (`outbox.svelte.ts:137-198`) — retry com backoff + `visibilitychange`, 4xx ⇒ estado `failed`; tratar `onabort` no IndexedDB.
34. **Refresh falho deixa sessão zumbi** (`client.ts:93-95`) — callback `onAuthLost` ⇒ logout + `/login`.
35. **Extrato sem virtualização nem paginação** (só 100 itens, `app.svelte.ts:298`) — usar `next_cursor` + TanStack Virtual.
36. **Dashboard soma 100 transações de qualquer mês** — usar `/analytics/summary` e `/by-category`.
37. Menores: Desfazer da recategorização quebra com categoria original null; data padrão do Quick-Add em UTC (`QuickAddDrawer.svelte:48,152,180`); regex `/uber|99/` casa valores com "99"; heurística local marcada como `ai_llm`; fechar drawer gravando ainda envia áudio; botão Demo em produção sem gate de env.

## Critérios de pronto
- `pnpm typecheck && pnpm build && pnpm test && pnpm --filter @fin4ncy/api test:evals` verdes.
- `docker build` dos dois Dockerfiles passa localmente.
- Testes novos cobrindo: worker inicia, IDOR em import/transactions, refresh concorrente, idempotency concorrente, DELETE concorrente, cashflow em Postgres real, timezone na virada do mês, logout limpando outbox.
- Um commit por lote.
