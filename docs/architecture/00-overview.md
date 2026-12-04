# 00 — Visão Geral da Arquitetura (`fin4ncy`)

Este documento consolida a arquitetura de referência do **fin4ncy** — um sistema financeiro pessoal **IA-first**, **Mobile-first**, fortemente categorizado e com **API REST desacoplada**. Ele serve como ponto de entrada navegável para a documentação detalhada de domínio, API, IA e frontend.

---

## 1. Visão Executiva e Pilares Arquiteturais

O **fin4ncy** resolve o maior motivo de abandono de aplicativos de finanças pessoais: o atrito de registrar e categorizar gastos manualmente todos os dias no celular. Sua arquitetura combina **experiência instantânea impulsionada por IA** com **rigor contábil 100% determinístico**.

> **Princípio Central:** *IA na interface, na semântica e na antecipação; determinismo absoluto no dinheiro, nos saldos e nas fronteiras de segurança.*

### Os 4 Pilares do fin4ncy

| Pilar | O que significa no fin4ncy | Como se materializa na arquitetura |
| :--- | :--- | :--- |
| **1. IA-First (com Determinismo Financeiro)** | Captura de gastos em < 5 segundos por texto livre, voz ou foto de recibo; copiloto conversacional e alertas proativos — sem nunca delegar matemática a um LLM. | Pipeline multimodal convergindo para `TransactionDraft`, Copiloto Agentic com tools **read-only** escopadas em `user_id` via SSE, e cálculos monetários/agregações 100% em SQL determinístico (`amount_cents`). |
| **2. Mobile-First & Ergonomia** | Projetado primariamente para uso com uma mão (zona do polegar) em smartphones, escalando progressivamente para tablet e desktop. | PWA instalável em **Svelte 5 (Runes) + shadcn-svelte**, Bottom Navigation Bar com botão central de Quick-Add IA, `Drawer` (`vaul-svelte`) no mobile vs `Dialog`/`Sheet` no desktop, Optimistic UI, virtualização de listas e fila offline (Outbox em IndexedDB). |
| **3. Categorização Inteligente e Híbrida** | Taxonomia clara de até 2 níveis (`Categoria -> Subcategoria`) + `Tags` transversais + aprendizado contínuo por usuário. | Motor em 3 camadas: (1) Regras determinísticas (`< 5ms`, `$0`) -> (2) Memória semântica por usuário (`pgvector` HNSW) -> (3) LLM com Structured Outputs restrito às categorias do usuário. Correções em 1 toque geram `ai_feedback_events` e sugerem novas regras. |
| **4. API REST Desacoplada** | Frontend e clientes futuros (app nativo, integrações) consomem um contrato formal, versionado e tipado. | API REST `/api/v1` em **TypeScript + Hono (`@hono/zod-openapi`) + Drizzle ORM**, OpenAPI 3.1 como fonte única de verdade gerando cliente `openapi-typescript` + `openapi-fetch`, paginação por cursor, `Idempotency-Key` e erros **RFC 7807**. |

### Invariantes Globais Verificados (Contrato Único)

Todos os documentos e camadas respeitam rigorosamente o mesmo conjunto de invariantes:
- **Dinheiro exato:** `amount_cents` (`BIGINT` / `int64`, positivo `> 0` em transações; assinado em saldos/totais) + `currency` ISO 4217 (`BRL` padrão). **Nunca `float`.**
- **Identificadores:** `UUIDv7` em todas as entidades (ordenável cronologicamente, ótimo para índices B-Tree e paginação por cursor).
- **Hierarquia de categorias:** máximo de 2 níveis (`categories.level IN (1, 2)` via `parent_id`), referenciada por um único `category_id` (categoria folha ou pai) + `tags` M:N.
- **Metadados de categorização:** `confidence_score` (`0.000`–`1.000`, limiar configurável `users.ai_confidence_threshold`, padrão `0.85`), `categorization_source` (`user | rule | ai_semantic | ai_llm | uncategorized`) e `needs_review`.
- **Isolamento e segurança:** `user_id NOT NULL` + PostgreSQL RLS em todas as tabelas de negócio, `user_id` injetado fora do schema de tools do LLM, PII redaction pré-LLM e Access JWT em memória + Refresh Token opaco em cookie `HttpOnly; Secure; SameSite=Lax` com rotação e *reuse detection*.

---

## 2. Arquitetura de Alto Nível (C4 — Contexto e Containers no Fly.io)

Toda a infraestrutura de produção roda no **Fly.io na região `gru` (São Paulo)** — minimizando latência mobile no Brasil e mantendo dados financeiros em território nacional (LGPD) — com comunicação interna isolada na rede privada criptografada **`6PN` (`*.internal`)**.

```mermaid
flowchart TB
    User["Usuário (Smartphone / Desktop)"]

    subgraph Edge["Fly Proxy (Anycast Edge + TLS Automático)"]
        Proxy["app.fin4ncy.app (PWA) & api.fin4ncy.app (REST/SSE)"]
    end

    subgraph FlyPriv["Fly.io Private Network (6PN / .internal — Região gru)"]
        subgraph Client["App: fin4ncy-web"]
            PWA["Svelte 5 + SvelteKit (@sveltejs/adapter-node) + shadcn-svelte\n(TanStack Query, Optimistic UI, IndexedDB Outbox,\nopenapi-fetch, SSE Client)"]
        end

        subgraph Backend["App: fin4ncy-api (Process Groups)"]
            API["Process: api — REST API /api/v1\n(Node 22 + Hono + Zod OpenAPI 3.1 + Drizzle ORM)"]
            Workers["Process: worker (24/7, sem HTTP público)\nBullMQ Workers + Crons Proativos\n(OCR/Vision, OFX/CSV/PDF, Embeddings, Insights)"]
        end

        subgraph Data["Persistência & Filas (.internal — Zero IP Público)"]
            DB[("Fly Managed Postgres\nPostgreSQL 16 + pgvector + pg_trgm\n(Ledger ACID, RLS com SET LOCAL, PgBouncer, HA/PITR)")]
            Queue[("App: fin4ncy-redis\nRedis 7 + Fly Volume (AOF, noeviction)\n(BullMQ + Rate Limit + Idempotency + Cache)")]
        end
    end

    subgraph Ext["Storage & Provedores Externos (Egress HTTPS)"]
        Storage[("Tigris Object Storage (S3 Privado)\n(Recibos, Áudios e Extratos\nSSE-S3 + Lifecycle TTL 24h–7d)")]
        LLM["LLMs (Model Routing + PII Redaction)\nFast / Balanced / Reasoning\n(Categorização, Parsing, Vision, Copiloto)"]
        STT["STT & Embeddings\n(Transcrição pt-BR & Vetores)"]
    end

    User -->|"HTTPS / TLS 1.3 (Toque, Voz, Câmera, Chat)"| Proxy
    Proxy -->|"PWA Shell / Assets"| PWA
    Proxy -->|"REST /api/v1 + SSE Copiloto"| API
    PWA -.->|"HTTPS JSON / SSE (Same-Site Cookie + Bearer JWT)"| Proxy

    API -->|"6PN .internal (SQL Determinístico + RLS)"| DB
    API -->|"Upload Criptografado / Presigned URLs"| Storage
    API -->|"6PN .internal (Enfileira Jobs & Cache)"| Queue
    API -->|"Parsing Síncrono / Copiloto (PII Redacted)"| LLM
    API -->|"STT Síncrono"| STT

    Workers -->|"6PN .internal (Consome Filas BullMQ)"| Queue
    Workers -->|"Lê/Remove Artefatos"| Storage
    Workers -->|"6PN .internal (Rascunhos, Embeddings & Insights)"| DB
    Workers -->|"Vision OCR / Batch Categorization / Narrativas"| LLM
    Workers -->|"Geração de Embeddings"| STT
```

### Fluxos Críticos de Ponta a Ponta

1. **Quick-Add por Texto ou Voz (Síncrono, < 1,2s–2,5s):** PWA envia texto/áudio para `POST /api/v1/transactions/parse` -> API aplica PII redaction, extrai rascunho (`TransactionDraft`) e roda Motor Híbrido -> usuário confirma em 1 toque -> Optimistic UI + `POST /api/v1/transactions` com `Idempotency-Key`.
2. **Foto de Recibo / Extrato Bancário (Assíncrono):** PWA comprime foto WebP e envia para `POST /api/v1/imports/receipts` (ou CSV/OFX/PDF para `POST /api/v1/imports`) -> `202 Accepted` com `ImportJob` -> Worker BullMQ executa QR Code NFC-e / Vision LLM ou parser determinístico + categorização -> usuário revisa (`GET /api/v1/imports/{import_id}`) e efetiva (`POST /api/v1/imports/{import_id}/confirm`).
3. **Recategorização e Aprendizado Contínuo:** toque na categoria no Extrato -> `PATCH /api/v1/transactions/{transaction_id}/category` -> grava `ai_feedback_events` -> enfileira `ai-embeddings` para atualizar `pgvector` -> após >= 2 correções iguais do mesmo estabelecimento, retorna `suggested_rule` para criação de regra determinística em 1 toque.
4. **Copiloto Financeiro (Streaming SSE):** PWA envia mensagem para `POST /api/v1/ai/conversations/{conversation_id}/messages` -> API executa loop de tools read-only (injetando `user_id` do JWT) sobre PostgreSQL -> transmite eventos SSE (`tool_call`, `tool_result`, `token`, `citations`, `done`, `error`) com citações validadas de transações reais.

---

## 3. Índice Navegável da Documentação

| Documento | Escopo e Conteúdo Principal |
| :--- | :--- |
| **[01-domain-and-data.md](./01-domain-and-data.md)** | Bounded Contexts, glossário ubíquo, ERD Mermaid, DDL completo PostgreSQL 16 + `pgvector` (incluindo `import_jobs` e `ai_insights`), seed de categorias clonado por usuário, splits, transferências sem dupla contagem, índices mobile, particionamento e RLS. |
| **[02-rest-api.md](./02-rest-api.md)** | Stack backend (Node 22, Hono, Drizzle, Redis/BullMQ), arquitetura em camadas, convenções REST (`/api/v1`, cursor pagination, `Idempotency-Key`, RFC 7807, rate limits), autenticação JWT + Refresh Cookie, catálogo de endpoints, protocolo SSE e filas assíncronas. |
| **[openapi-outline.yaml](./openapi-outline.yaml)** | Especificação formal **OpenAPI 3.1** (33 paths, 36 schemas) pronta para geração de cliente TypeScript tipado (`openapi-typescript` + `openapi-fetch`) e validação de contrato. |
| **[03-ai-first-architecture.md](./03-ai-first-architecture.md)** | Fronteira IA vs. Determinismo, pipeline híbrido de categorização em 3 camadas + feedback loop, entrada multimodal (`TransactionDraft`), Copiloto Agentic com tools read-only, inteligência proativa, model routing, PII redaction/LGPD e suite de evals. |
| **[04-mobile-first-ui.md](./04-mobile-first-ui.md)** | Stack Svelte 5 (Runes) + SvelteKit + `shadcn-svelte` + Tailwind v4 + LayerChart, ergonomia thumb-first (Bottom Nav + FAB IA + Sidebar desktop), mapeamento de componentes, Optimistic UI, PWA/offline outbox, virtualização, temas e acessibilidade WCAG 2.1 AA. |
| **[05-infrastructure-flyio.md](./05-infrastructure-flyio.md)** | Topologia Fly.io na região `gru` com rede privada `6PN`, apps `fin4ncy-web` e `fin4ncy-api` (process groups `api` + `worker`), Fly Managed Postgres (`pgvector` + PgBouncer + RLS `SET LOCAL`), Redis 7 dedicado para BullMQ, Tigris privado (LGPD), `fly.toml`, Dockerfiles, GitHub Actions CI/CD e estimativa de custos. |

---

## 4. Registro das Principais Decisões Arquiteturais (ADRs Resumidos)

| ID | Decisão | Alternativas Consideradas | Motivo Principal |
| :--- | :--- | :--- | :--- |
| **ADR-01** | **Centavos inteiros (`amount_cents: BIGINT`) + `currency` ISO 4217** | `DECIMAL/NUMERIC` no JSON ou `FLOAT` | Elimina erros IEEE 754, evita problemas de serialização decimal em JS/JSON e simplifica aritmética e parsing de LLMs. |
| **ADR-02** | **Identificadores `UUIDv7` em todas as entidades** | `BIGSERIAL` ou `UUIDv4` | Ordenação temporal preserva localidade B-Tree, elimina fragmentação de índice, não expõe volume de dados e serve de desempate em paginação por cursor. |
| **ADR-03** | **Hierarquia estrita de 2 níveis com `category_id` único + seed clonado por usuário** | Árvore ilimitada (N níveis) ou categorias globais (`user_id NULL`) | Imposta declarativamente por FK composta no Postgres; permite customização total sem overrides, RLS uniforme e seleção em 1–2 toques no mobile. |
| **ADR-04** | **Transferências em par atômico (`out`/`in` + `transfer_group_id`)** | Linha única com `from_account_id`/`to_account_id` | Mantém o cálculo de saldo uniforme (`SUM(signed_amount_cents)`) e garante zero dupla contagem em gastos, orçamentos e pagamento de faturas de cartão. |
| **ADR-05** | **Pipeline híbrido de categorização (Regras -> `pgvector` -> LLM)** | LLM puro para todas as transações | Reduz custo e latência drasticamente (Camada 1 em < 5ms a $0; Camada 2 personalizada por usuário em ~30ms) e melhora continuamente sem fine-tuning. |
| **ADR-06** | **IA nunca executa matemática nem gera SQL; tools read-only com `user_id` fora do schema** | Text-to-SQL ou cálculo pelo LLM | Zero alucinação numérica em saldos/totais e imunidade estrutural contra prompt injection cross-tenant (reforçada por RLS no PostgreSQL). |
| **ADR-07** | **Backend TypeScript com Hono + `@hono/zod-openapi` + Drizzle ORM + BullMQ** | Fastify/NestJS + Prisma | Geração direta de OpenAPI 3.1 a partir de Zod, suporte nativo ergonômico a SSE, SQL explícito para `pgvector`/agregações e compartilhamento de ecossistema com o frontend. |
| **ADR-08** | **Access JWT em memória (15 min) + Refresh Token opaco em cookie `HttpOnly` com rotação** | JWT em `localStorage` ou sessão puramente stateful | Mitiga XSS (refresh invisível ao JS) e CSRF (`SameSite=Lax` + `Origin` + `X-Requested-With`), mantendo sessões mobile longas com revogação por dispositivo. |
| **ADR-09** | **Frontend Svelte 5 (Runes) + SvelteKit híbrido (`(app)/` SPA) + `shadcn-svelte` PWA** | App nativo React Native/Flutter desde o dia 1 | Time-to-market rápido, bundle enxuto para 4G/3G, instalação sem loja (PWA + outbox offline) e reatividade granular sem Virtual DOM. |
| **ADR-10** | **Hospedagem no Fly.io (`gru`) com Fly Managed Postgres, Redis 7 dedicado em Machine/Volume e Tigris** | Upstash Redis para BullMQ ou clouds multi-serviço dispersas | Baixa latência mobile no Brasil + residência LGPD na rede privada `6PN`; `noeviction` + AOF no Redis dedicado evita falhas e explosão de custos do BullMQ no Upstash; Tigris S3 privado com lifecycle simplifica retenção de recibos; process group `worker` sem HTTP garante execução 24/7 sem auto-stop. |

---

## 5. Roadmap de Implementação em Fases

### Fase 1 — MVP Core Financeiro + Categorização Inteligente
**Objetivo:** entregar o controle financeiro mobile-first completo, rápido e com categorização híbrida funcional.
- **Infra & Dados (Fly.io `gru`):** provisionar ambientes `staging` e `production` no Fly.io (`fin4ncy-web`, `fin4ncy-api` com process groups `api`+`worker`, `fin4ncy-redis` com Volume AOF + `noeviction`, Fly Managed Postgres com `pgvector` + `pg_trgm` + PgBouncer), migrations iniciais via `release_command` (`users`, `accounts`, `categories` com seed clonado, `transactions`, `tags`, `categorization_rules`, `budgets`, `ai_feedback_events`), RLS com `SET LOCAL` e pipeline GitHub Actions.
- **Backend REST (`/api/v1`):** Auth (JWT + Refresh rotation), CRUD de Contas, Transações (com `Idempotency-Key`, transferências sem dupla contagem e cursor pagination), Categorias/Tags, Regras Determinísticas, Orçamentos e Analytics SQL (`/analytics/summary`, `/by-category`, `/cashflow`).
- **IA v1:** Pipeline Híbrido de Categorização (Camadas 1, 2 e 3 com Structured Outputs + PII redaction), endpoint `PATCH /transactions/{id}/category` com feedback loop, fila `ai-embeddings` e sugestão de regra determinística.
- **Frontend Mobile-First:** App shell Svelte 5 + `shadcn-svelte` + PWA básico, Bottom Nav + Sidebar desktop, Dashboard com saldo/orçamentos, Extrato virtualizado com recategorização em 1 toque (`CategoryPickerDrawer` + Optimistic UI + `Sonner` com "Desfazer") e Quick-Add manual/estruturado.

### Fase 2 — Entrada IA Multimodal + Copiloto Financeiro
**Objetivo:** consolidar a proposta *IA-first* eliminando o atrito de entrada e habilitando consultas conversacionais.
- **Entrada Multimodal:**
  - `POST /transactions/parse` e `POST /transactions/quick` para texto natural em pt-BR e áudio/voz (STT -> `TransactionDraft` com preview em 1 toque).
  - `POST /imports/receipts` (`202 Accepted`) + bucket privado **Tigris** (SSE-S3, Presigned URLs 5 min, lifecycle 24h–7d) + fila `receipt-ocr` (atalho determinístico QR Code NFC-e + fallback Vision LLM) com compressão WebP no mobile e revisão de rascunho.
- **Copiloto Financeiro:** tabelas `ai_conversations`/`ai_messages`, catálogo completo das 7 tools read-only, streaming SSE (`POST /ai/conversations/{id}/messages`) com heartbeats de 10–12s no Fly Proxy e citações validadas de transações reais, mais UI conversacional no mobile.
- **Offline & Qualidade:** Outbox offline em IndexedDB no PWA, rate limits/circuit breakers por tier de modelo e suite automatizada de Evals (categorização, parsing e segurança/prompt injection) como gate em CI/CD.

### Fase 3 — Importações em Lote, Inteligência Proativa & Escala
**Objetivo:** automatizar a conciliação de extratos, antecipar riscos financeiros e preparar a plataforma para escala e contas compartilhadas.
- **Importações & Recorrências:** `POST /imports` + fila `statement-import` para OFX, CSV e PDF de faturas (com reconciliação obrigatória de totais em centavos e deduplicação idempotente); `recurring_rules` + projeção determinística de fluxo de caixa; caminho evolutivo para conectores **Open Finance Brasil** reutilizando o pipeline de deduplicação e categorização.
- **Inteligência Proativa:** tabela `ai_insights` + fila `ai-insights` (detecção de assinaturas e reajustes, anomalias por mediana/IQR, pacing de orçamento e resumos semanais/mensais com controle de fadiga e notificações push PWA).
- **Extensibilidade & Escala:** suporte na UI a `transaction_splits`, particionamento `HASH (user_id)` em `transactions`/`ai_feedback_events`, tabela materializada `monthly_category_summaries`, escala HA no Fly.io (2+ Machines `api`/`worker` + Managed Postgres HA + separação de Redis de cache vs BullMQ), Passkeys/WebAuthn e evolução *expand-and-contract* para `workspaces` compartilhados (casal/família).
