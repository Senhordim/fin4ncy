# 04 — Arquitetura Frontend Mobile-First (Svelte 5 + shadcn-svelte)

Este documento define a arquitetura de frontend do **fin4ncy**, um sistema financeiro pessoal **IA-first**, **Mobile-first** e fortemente categorizado. O frontend opera como cliente desacoplado consumindo a API REST `/api/v1` (especificada em OpenAPI 3.1), priorizando ergonomia na zona do polegar, captura multimodal instantânea (texto, voz e câmera) e feedback visual imediato via Optimistic UI.

---

## 1. Princípios de Design e Invariantes de Contrato

### 1.1 Princípios de Experiência (UX)
- **Captura em < 5 segundos**: registrar um gasto no celular deve exigir o menor número possível de toques — idealmente falar, digitar uma frase natural ou fotografar o recibo e confirmar em 1 toque.
- **Categorização sem atrito**: a IA sugere `Categoria -> Subcategoria` e `Tags` automaticamente; o usuário apenas valida ou corrige em um bottom sheet de 1 toque, alimentando o loop de aprendizado.
- **Polegar no controle (Thumb-First)**: ações primárias (navegação, Quick-Add IA, filtros rápidos, confirmação) ficam ancoradas na metade inferior da tela.
- **Clareza numérica**: todos os valores monetários usam `font-variant-numeric: tabular-nums`, sem aritmética em ponto flutuante no cliente e com distinção visual que não depende apenas de cor (sinal `+/-`, ícone e contraste AA).

### 1.2 Invariantes Compartilhados com a API REST (`/api/v1`)
- **Valores monetários**: trafegados exclusivamente como inteiros em centavos (`amount_cents: number`) acompanhados do código ISO 4217 (`currency: string`, padrão `'BRL'`). A UI nunca realiza cálculos com `float`; toda exibição passa por `Intl.NumberFormat`.
- **Identificadores**: `UUIDv7` em todas as entidades. O cliente pode gerar `UUIDv7` (e `Idempotency-Key`) para transações otimistas e rascunhos offline.
- **Categorização hierárquica**: máximo de 2 níveis (`Categoria -> Subcategoria`, onde subcategorias são registros em `categories` com `parent_id`) + `Tags` livres + metadados de IA (`confidence_score`, `categorization_source`: `'user' | 'rule' | 'ai_semantic' | 'ai_llm' | 'uncategorized'`).
- **Contratos REST**: paginação por cursor (`cursor` / `next_cursor`) para scroll infinito mobile, erros padronizados em **RFC 7807 Problem Details**, streaming via **SSE** para o Copiloto Financeiro e processamento assíncrono via `ImportJob` (`id`) para OCR de recibos e importações.

### 1.3 Utilitário Canônico de Dinheiro (`src/lib/utils/money.ts`)
```ts
const formatterCache = new Map<string, Intl.NumberFormat>();

export function formatMoney(
  amountCents: number,
  currency: string = 'BRL',
  locale: string = 'pt-BR'
): string {
  const key = `${locale}:${currency}`;
  let fmt = formatterCache.get(key);
  if (!fmt) {
    fmt = new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
    formatterCache.set(key, fmt);
  }
  return fmt.format(amountCents / 100);
}

/** Converte dígitos digitados em máscara de centavos inteiros (ex.: "8990" -> 8990). */
export function parseDigitsToCents(rawInput: string): number {
  const digits = rawInput.replace(/\D/g, '');
  return digits.length === 0 ? 0 : Number.parseInt(digits, 10);
}
```

---

## 2. Stack Frontend

| Camada | Tecnologia Recomendada | Justificativa no fin4ncy |
| :--- | :--- | :--- |
| **Framework UI** | **Svelte 5** (Runes: `$state`, `$derived`, `$effect`, `$props`, `{#snippet}`) | Reatividade granular sem Virtual DOM, bundle reduzido para redes móveis 4G/3G e sintaxe previsível para estado reativo em `.svelte.ts`. |
| **Meta-framework** | **SvelteKit** (modo híbrido SPA/SSR) | Roteamento file-based, code-splitting automático por rota e integração nativa com PWA. Rotas públicas/auth podem usar `prerender: true` ou SSR leve; o shell autenticado `(app)/` opera em modo SPA (`ssr = false`) para transições instantâneas estilo app nativo e compatibilidade offline com IndexedDB/Service Worker, consumindo `/api/v1` de forma desacoplada. |
| **Design System / Componentes** | **shadcn-svelte** (sobre **Bits UI** v1+ e **vaul-svelte**) | Código-fonte próprio no repositório (`src/lib/components/ui`), acessibilidade WAI-ARIA nativa, suporte completo a Svelte 5 Runes e drawers com física de arrastar no mobile (`vaul-svelte`). |
| **Estilização** | **Tailwind CSS v4** | Tokens semânticos via CSS Variables (`--background`, `--income`, `--expense`, `--ai-accent`), suporte nativo a `dvh` e `safe-area-inset-*`. |
| **Ícones** | **Lucide** (`lucide-svelte`) | Biblioteca leve, tree-shakeable e com nomes padronizados para mapear ícones escolhidos pelo usuário em categorias customizadas. |
| **Gráficos** | **LayerChart** (principal) / **Unovis** (alternativa) | **LayerChart** é nativo em Svelte (suporte Svelte 5), composável com Tailwind/SVG, muito leve e suporta interação *touch-scrub* em gráficos de fluxo de caixa e gastos por categoria. **Unovis** fica como alternativa caso sejam necessários gráficos analíticos avançados prontos. |
| **Cliente API Tipado** | **`openapi-typescript` + `openapi-fetch`** | Gera tipos TypeScript diretamente do contrato OpenAPI 3.1 (`/api/v1`) em build/CI. Zero overhead em runtime, autocomplete completo de paths/queries/payloads e tipagem estrita de erros RFC 7807. |
| **Server State & Cache** | **TanStack Query** (`@tanstack/svelte-query`) | Cache declarativo, `createInfiniteQuery` para cursor pagination, invalidação seletiva e suporte de primeira classe a **Optimistic UI** com rollback automático. |
| **Virtualização** | **TanStack Virtual** (`@tanstack/svelte-virtual`) | Renderiza apenas os itens visíveis no extrato, mantendo 60 fps em dispositivos Android de entrada mesmo com milhares de transações. |
| **PWA & Offline** | **`@vite-pwa/sveltekit`** (Workbox) + **`idb-keyval`** | Manifest instalável, cache de app shell e fila de rascunhos offline (Outbox) persistida em IndexedDB. |
| **Tema** | **`mode-watcher`** | Alternância Dark/Light/System sem flash de tema incorreto (FOUC), integrado ao ecossistema `shadcn-svelte`. |

### 2.1 Pipeline do Cliente API Tipado (`src/lib/api/client.ts`)
O contrato `openapi-outline.yaml` (e futuramente o schema OpenAPI servido pelo backend) gera `src/lib/api/schema.d.ts` via:
```bash
npx openapi-typescript docs/architecture/openapi-outline.yaml -o src/lib/api/schema.d.ts
```

O cliente `openapi-fetch` encapsula autenticação (**Access JWT mantido apenas em memória** enviado em `Authorization: Bearer <token>` + **Refresh Token em cookie `HttpOnly`** com header `X-Requested-With: fin4ncy-web` em `/auth/refresh` e `/auth/logout`), renovação transparente de sessão (401 -> single-flight `/auth/refresh` -> retry único), envio de `Idempotency-Key` em mutações críticas e normalização de erros RFC 7807 (`ProblemDetails`):

```ts
import createClient, { type Middleware } from 'openapi-fetch';
import type { paths } from './schema';

export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail?: string;
  instance?: string;
  code: string;
  trace_id: string;
  errors?: Array<{ field: string; message: string }>;
}

let accessToken: string | null = null;
export const setAccessToken = (token: string | null) => {
  accessToken = token;
};

const authMiddleware: Middleware = {
  async onRequest({ request }) {
    request.headers.set('Accept', 'application/json');
    if (accessToken) {
      request.headers.set('Authorization', `Bearer ${accessToken}`);
    }
    const path = new URL(request.url, window.location.origin).pathname;
    if (path.endsWith('/auth/refresh') || path.endsWith('/auth/logout')) {
      request.headers.set('X-Requested-With', 'fin4ncy-web');
    }
    return request;
  },
  async onResponse({ response }) {
    if (response.status === 401) {
      // Dispara fila única de POST /api/v1/auth/refresh (cookie HttpOnly + X-Requested-With)
      // Em caso de falha no refresh, limpa estado em memória e redireciona para /login
    }
    return response;
  }
};

export const api = createClient<paths>({
  baseUrl: import.meta.env.VITE_API_BASE_URL ?? '/api/v1',
  credentials: 'include'
});

api.use(authMiddleware);
```

---

## 3. Arquitetura Mobile-First e Ergonomia

### 3.1 Layout Centrado na Zona do Polegar e Adaptação Responsiva

O layout adota **mobile-first estrito** (`< 768px` como experiência primária) e escala progressivamente para tablet/desktop (`>= 768px`) sem duplicar regras de negócio:

```mermaid
flowchart LR
  subgraph Mobile["Mobile (< 768px) — Thumb-First"]
    direction TB
    MTop["Header Compacto (Saldo/Mês + Avatar/Mais)"]
    MBody["Área Scrollável (100dvh - Header - BottomNav)"]
    MNav["Bottom Navigation Bar Fixa (safe-area-bottom)<br/>Início | Extrato | [+ IA Quick-Add] | Orçamentos | Copiloto"]
    MTop --> MBody --> MNav
  end

  subgraph Desktop["Tablet / Desktop (>= 768px) — Produtividade"]
    direction LR
    DSide["Sidebar Colapsável (shadcn Sidebar)<br/>Início, Extrato, Orçamentos, Copiloto,<br/>Categorias, Regras, Contas, Importar"]
    subgraph DMain["Área Principal"]
      direction TB
      DTop["Top Bar (Seletor de Mês + Botão Cmd+K / Quick-Add IA)"]
      DContent["Grid Responsivo (2-3 colunas) + Painel Lateral de Detalhes"]
      DTop --> DContent
    end
    DSide --> DMain
  end
```

#### Composição da Bottom Navigation Bar (Mobile)
Altura base de `64px` acrescida de `env(safe-area-inset-bottom)` para iOS/Android gesture bar:
1. **Início (`/`)**: saldo consolidado, resumo receitas vs. despesas do mês, cards de insights proativos da IA e últimas transações.
2. **Extrato (`/transactions`)**: lista virtualizada agrupada por dia, busca rápida, filtros por conta/categoria/badge IA e recategorização em 1 toque.
3. **Botão Central Destacado — IA / Quick-Add**: botão circular elevado (`52x52px`, ícone `Sparkles` + `Plus`) na posição central ergonômica. Um toque abre o **Quick-Add Drawer**; pressionar/segurar (ou tocar no atalho de microfone) ativa entrada por voz imediatamente.
4. **Orçamentos (`/budgets`)**: progresso por categoria/subcategoria (`Progress`), alertas de limite próximo/estourado e projeção do mês.
5. **Copiloto (`/copilot`)**: chat conversacional com streaming SSE, perguntas sugeridas e citações clicáveis de transações.

> **Acesso a áreas secundárias no mobile**: `Contas`, `Categorias & Tags`, `Regras de Categorização`, `Importar OFX/CSV` e `Configurações` ficam acessíveis pelo ícone de perfil/menu no header superior direito (abrindo um `Sheet` ou página `/more`), mantendo a Bottom Bar enxuta com exatamente 5 alvos.

#### Adaptação Tablet / Desktop (`md:` e `lg:`)
- A Bottom Navigation Bar é ocultada (`md:hidden`) e substituída pela **Sidebar colapsável** (`shadcn-svelte` Sidebar).
- Atalho global **`Cmd/Ctrl + K`** abre a paleta `Command` permitindo tanto navegação rápida quanto **lançamento instantâneo por linguagem natural** (ex.: digitar `> 45,00 uber aeroporto` e pressionar Enter).
- No Extrato desktop, clicar em uma transação abre um painel lateral (`Sheet` à direita ou split-view) em vez de um `Drawer` inferior.

#### Regras Ergonomicamente Obrigatórias
- Uso de `min-h-dvh` / `h-dvh` (nunca `100vh`) para evitar cortes causados pela barra de endereço dinâmica do Safari iOS / Chrome Android.
- Padding de segurança: `pb-[calc(4rem+env(safe-area-inset-bottom))]` nas listas roláveis para que o último item nunca fique escondido atrás da Bottom Bar.
- `overscroll-behavior-y: contain` em drawers e modais para impedir *pull-to-refresh* acidental do navegador.

---

### 3.2 Fluxos IA-First no Mobile

#### A. Quick-Add Multimodal (Texto Natural, Voz e Câmera de Recibo)
O **Quick-Add Drawer** (`vaul-svelte`) abre ancorado na base da tela com três abas (`Tabs`) de troca rápida: **Texto**, **Voz** e **Recibo** (além de um botão discreto "Formulário manual" para quem prefere preencher campo a campo).

```mermaid
sequenceDiagram
  actor U as Usuário (Mobile)
  participant UI as Quick-Add Drawer (Svelte 5)
  participant API as REST API (/api/v1)
  participant Job as Worker OCR / IA

  alt Texto Natural ou Voz
    U->>UI: Digita "paguei 89,90 na farmácia no crédito ontem"<br/>ou grava áudio (MediaRecorder)
    UI->>API: POST /api/v1/transactions/parse (texto ou áudio)
    API-->>UI: Preview JSON (amount_cents: 8990, currency: "BRL",<br/>date, account_id, category, subcategory, tags, confidence_score)
    UI->>U: Exibe Card de Preview com Badge IA + Chips editáveis
    U->>UI: 1 toque em "Confirmar" (ou edita chip de categoria/conta)
    UI->>UI: Optimistic UI (insere no Extrato com UUIDv7 local)
    UI->>API: POST /api/v1/transactions (Idempotency-Key: UUIDv7)
    API-->>UI: 201 Created (transação persistida)
    UI->>U: Toast Sonner "Gasto salvo" + botão "Desfazer"
  else Câmera de Recibo (Assíncrono)
    U->>UI: Captura foto (capture="environment")
    UI->>UI: Compressão client-side (WebP, max 1600px)
    UI->>API: POST /api/v1/imports/receipts (multipart/form-data)
    API-->>UI: 202 Accepted { id: import_id, status: "queued" } (ImportJob)
    UI->>U: Fecha Drawer + exibe banner/toast "Analisando recibo..."
    Job-->>API: OCR + Vision LLM concluído
    UI->>API: GET /api/v1/imports/{import_id} (polling leve)
    API-->>UI: ImportJob { status: "ready_for_review", preview }
    UI->>U: Notificação "Recibo pronto para revisar" -> abre Preview 1 toque
    U->>UI: Confirma itens extraídos
    UI->>API: POST /api/v1/imports/{import_id}/confirm
    API-->>UI: 200 OK (transação efetivada)
  end
```

Detalhes críticos de UX em cada modalidade:
- **Texto natural**: campo focado automaticamente, com `enterkeyhint="send"`, chips de sugestões recentes abaixo do input e exibição de **Card de Preview** estruturado:
  - Valor em destaque (`R$ 89,90`, editável por toque com teclado numérico `inputmode="numeric"`).
  - Chip de **Categoria -> Subcategoria** com cor, ícone e **Badge de Confiança IA**.
  - Chips compactos de **Conta/Cartão**, **Data** e **Tags**.
  - Botão primário full-width na base do drawer: **"Confirmar lançamento"**.
- **Voz (STT)**: utiliza `MediaRecorder` (`audio/webm` ou `audio/mp4` conforme suporte iOS Safari) com indicador visual de onda sonora, timer e botão cancelar/enviar. O áudio é enviado ao endpoint `POST /api/v1/transactions/parse` (`multipart/form-data`) para transcrição e parsing síncronos, retornando o mesmo Card de Preview.
- **Câmera de Recibo**: `<input type="file" accept="image/*" capture="environment">` com compressão client-side via `OffscreenCanvas`/`HTMLCanvasElement` (reduzindo fotos de 8 MB para ~250 KB WebP) antes do upload assíncrono em `POST /api/v1/imports/receipts` (`202 Accepted` retornando `ImportJob` com `id`). Como o OCR/Vision pode levar alguns segundos, a UI **não bloqueia** o usuário: fecha o drawer, acompanha o processamento via `GET /api/v1/imports/{import_id}` e, após revisão em 1 toque, efetiva o lançamento via `POST /api/v1/imports/{import_id}/confirm`.

#### B. Copiloto Financeiro (Streaming SSE)
- Consome o endpoint de streaming do Copiloto **`POST /api/v1/ai/conversations/{conversation_id}/messages`** via `fetch` + `ReadableStream` com parsing SSE (permitindo envio do header `Authorization: Bearer` e `AbortController` para cancelar geração).
- Trata os eventos SSE padronizados (`tool_call`, `tool_result`, `token`, `citations`, `done`, `error`), renderizando tokens incrementalmente dentro de bolhas responsivas, com indicador de *tool-calling* transparente (ex.: *"Consultando gastos de Alimentação em março..."*).
- **Citações acionáveis**: quando o Copiloto referencia transações ou categorias reais retornadas pelas tools, a UI renderiza chips/cards clicáveis que abrem o detalhe da transação ou filtram o Extrato diretamente.

---

### 3.3 Gestão de Categorias e Recategorização Rápida

A categorização é o coração do fin4ncy e precisa ser visualmente escaneável e corrigível em 1 toque:

- **Representação visual**: cada transação no Extrato exibe o ícone Lucide da categoria dentro de um círculo colorido (cor da Categoria Pai), título do estabelecimento, linha secundária com `Categoria • Subcategoria` + tags, e valor alinhado à direita.
- **Badges de Confiança da IA**:
  - `categorization_source === 'rule'` ou `'user'`: sem badge de incerteza (visual limpo).
  - `categorization_source === 'ai_semantic'` ou `'ai_llm'` com `confidence_score >= 0.85`: micro-ícone `Sparkles` discreto ao lado da categoria (`title="Sugerido por IA"`).
  - `categorization_source === 'uncategorized'` ou IA com `confidence_score < 0.85`: `Badge` em destaque suave (`Revisar IA`) clicável diretamente na lista, além de filtro rápido **"Pendentes de revisão"** no topo do Extrato.
- **Fluxo de Recategorização Rápida (Bottom Sheet)**:
  1. Usuário toca na categoria ou no badge `Revisar IA` de qualquer transação.
  2. Abre o `CategoryPickerDrawer` (`Drawer` no mobile / `Popover` ou `Dialog` no desktop) com:
     - Input de busca instantânea (`Command`) focado sob demanda.
     - Seção **"Sugestões"** no topo (top 3 categorias sugeridas pela IA ou mais usadas recentemente).
     - Árvore de **Categoria Pai -> Subcategorias** com ícones e cores, além de atalho "+ Nova categoria".
  3. Ao tocar na categoria escolhida:
     - O drawer fecha imediatamente e a lista atualiza via **Optimistic UI**.
     - Dispara `PATCH /api/v1/transactions/{transaction_id}/category` enviando apenas `{ category_id }` (seja categoria nível 1 ou subcategoria nível 2, cujo pai é derivado via `parent_id`), sinalizando feedback de correção à IA.
     - Exibe toast `Sonner` na parte inferior (acima da Bottom Nav): **"Categoria atualizada para Saúde • Farmácia"** com botão **"Desfazer"**.
     - Se a resposta retornar `suggested_rule` (ex.: merchant recorrente corrigido pelo usuário), o toast ou um mini-banner oferece ação em 1 toque: **"Sempre usar para 'Drogaria X'?"** -> `POST /api/v1/categorization-rules`.

---

## 4. Mapeamento de Componentes `shadcn-svelte` e Estrutura de Diretórios

### 4.1 Estrutura de Diretórios (`apps/web` ou raiz SvelteKit)

```text
src/
├── app.css                          # Tailwind v4 + tokens semânticos (light/dark/income/expense/ai)
├── app.html                         # Meta viewport-fit=cover, theme-color, manifest
├── service-worker.ts                # Service Worker (Workbox / cache + fallback offline)
├── lib/
│   ├── api/
│   │   ├── schema.d.ts              # Gerado automaticamente por openapi-typescript
│   │   ├── client.ts                # Instância openapi-fetch + middlewares (Auth, Idempotency)
│   │   ├── sse.ts                   # Helper de streaming SSE com AbortController (Copiloto)
│   │   └── queries/                 # Query keys e hooks TanStack Query por domínio
│   │       ├── transactions.ts
│   │       ├── categories.ts
│   │       ├── budgets.ts
│   │       └── analytics.ts
│   ├── components/
│   │   ├── ui/                      # Primitivos shadcn-svelte (gerados via CLI, customizados)
│   │   │   ├── badge/
│   │   │   ├── button/
│   │   │   ├── card/
│   │   │   ├── command/
│   │   │   ├── dialog/
│   │   │   ├── drawer/              # vaul-svelte
│   │   │   ├── progress/
│   │   │   ├── sheet/
│   │   │   ├── sidebar/
│   │   │   ├── skeleton/
│   │   │   ├── sonner/
│   │   │   └── tabs/
│   │   └── shared/                  # Wrappers reutilizáveis do projeto
│   │       ├── ResponsiveModal.svelte   # Drawer (<768px) <-> Dialog (>=768px)
│   │       ├── MoneyDisplay.svelte      # Intl.NumberFormat + tabular-nums + cor/sinal acessível
│   │       ├── MoneyInput.svelte        # Input numérico em centavos inteiros
│   │       ├── CategoryIcon.svelte      # Mapeia nome Lucide + cor semântica
│   │       ├── AiConfidenceBadge.svelte # Badge "Sugerido por IA" / "Revisar IA"
│   │       ├── BottomNav.svelte         # Navegação fixa mobile com FAB central IA
│   │       └── AppSidebar.svelte        # Sidebar colapsável tablet/desktop
│   ├── features/                    # Módulos orientados a domínio/fluxo
│   │   ├── quick-add/
│   │   │   ├── QuickAddDrawer.svelte
│   │   │   ├── NaturalTextInput.svelte
│   │   │   ├── VoiceRecorder.svelte
│   │   │   ├── ReceiptCapture.svelte
│   │   │   └── TransactionPreviewCard.svelte
│   │   ├── transactions/
│   │   │   ├── TransactionListVirtual.svelte
│   │   │   ├── TransactionRow.svelte
│   │   │   ├── TransactionFilters.svelte
│   │   │   └── TransactionDetailModal.svelte
│   │   ├── categories/
│   │   │   ├── CategoryPickerDrawer.svelte
│   │   │   ├── CategoryTreeEditor.svelte
│   │   │   └── RuleSuggestionToast.svelte
│   │   ├── budgets/
│   │   │   ├── BudgetCard.svelte
│   │   │   └── BudgetProgressBar.svelte
│   │   ├── dashboard/
│   │   │   ├── BalanceSummaryCard.svelte
│   │   │   ├── SpendingByCategoryChart.svelte # LayerChart
│   │   │   └── ProactiveInsightsCarousel.svelte
│   │   └── ai-copilot/
│   │       ├── CopilotChat.svelte
│   │       ├── MessageBubble.svelte
│   │       └── CitedTransactionsList.svelte
│   ├── state/                       # Estado reativo global com Svelte 5 Runes (.svelte.ts)
│   │   ├── ui.svelte.ts             # Estado do QuickAddDrawer, CommandPalette, filtros ativos
│   │   ├── offline-queue.svelte.ts  # Outbox IndexedDB para lançamentos offline
│   │   └── media.svelte.ts          # Media queries reativas (isMobile, prefersReducedMotion)
│   └── utils/
│       ├── money.ts                 # formatMoney, parseDigitsToCents
│       ├── uuid.ts                  # Geração de UUIDv7 client-side (ex.: uuidv7)
│       └── image.ts                 # Compressão WebP client-side para recibos
└── routes/
    ├── (auth)/                      # Login, registro, recuperação (layout limpo)
    └── (app)/                       # Shell autenticado (ssr = false, BottomNav/Sidebar)
        ├── +layout.svelte           # QueryClientProvider, ModeWatcher, Toaster, QuickAddDrawer
        ├── +page.svelte             # Início (Dashboard)
        ├── transactions/+page.svelte
        ├── budgets/+page.svelte
        ├── copilot/+page.svelte
        ├── categories/+page.svelte
        └── more/+page.svelte        # Hub mobile para Contas, Regras, Importações, Ajustes
```

### 4.2 Tabela de Mapeamento de Primitivos `shadcn-svelte`

| Caso de Uso no fin4ncy | Primitivo Mobile (`< 768px`) | Primitivo Desktop (`>= 768px`) | Observações de Implementação |
| :--- | :--- | :--- | :--- |
| **Quick-Add IA (Texto/Voz/Recibo)** | `Drawer` (`vaul-svelte`) | `Dialog` | Encapsulado em `ResponsiveModal.svelte`; no mobile ocupa até `85dvh` com *snap points*. |
| **Seletor / Recategorização Rápida** | `Drawer` + `Command` | `Popover` ou `Dialog` + `Command` | Busca instantânea sem teclado cobrir resultados (`scroll-into-view`). |
| **Detalhe e Edição de Transação** | `Drawer` | `Sheet` (lado direito) | Permite editar valor, tags, split ou excluir sem perder posição no scroll do extrato. |
| **Paleta Global / Busca de Transações** | `Drawer` + `Command` | `Command.Dialog` (`Cmd+K`) | Busca unificada: transações, categorias, atalhos e comando rápido de lançamento. |
| **Cards de Saldo, Resumo e Insights IA** | `Card` | `Card` | Hierarquia tipográfica clara; valores com `tabular-nums`. |
| **Status IA, Confiança e Tags** | `Badge` | `Badge` | Variantes customizadas: `ai-high`, `ai-review`, `tag`, `offline-pending`. |
| **Progresso de Orçamentos** | `Progress` | `Progress` | Cor semântica dinâmica: `< 80%` neutro/primário, `80–100%` alerta âmbar, `> 100%` destrutivo + ícone de alerta. |
| **Alternância de Modalidade / Filtros** | `Tabs` | `Tabs` | Texto / Voz / Recibo no Quick-Add; Todas / Despesas / Receitas / Revisar IA no Extrato. |
| **Feedback Pós-Ação com "Desfazer"** | `Sonner` (`position="bottom-center"` com offset acima da Bottom Nav) | `Sonner` (`position="bottom-right"`) | Ações `Desfazer` (reverte mutação/recategorização) e `Criar regra` em 1 toque. |
| **Carregamento Estrutural** | `Skeleton` | `Skeleton` | Espelha exatamente a altura dos cards e linhas de transação (CLS ~ 0). |
| **Ações Destrutivas (Excluir conta/lote)** | `AlertDialog` | `AlertDialog` | Evita exclusões acidentais por toque involuntário. |
| **Navegação Principal** | `BottomNav` (custom) + `Sheet` (menu Mais) | `Sidebar` (`shadcn-svelte`) | Sidebar colapsável para ícones em telas médias (`md`). |

### 4.3 Padrão `ResponsiveModal.svelte` (Svelte 5 Runes)
```svelte
<script lang="ts">
  import type { Snippet } from 'svelte';
  import * as Dialog from '$lib/components/ui/dialog';
  import * as Drawer from '$lib/components/ui/drawer';
  import { media } from '$lib/state/media.svelte';

  let {
    open = $bindable(false),
    title,
    description,
    children
  }: {
    open: boolean;
    title: string;
    description?: string;
    children: Snippet;
  } = $props();
</script>

{#if media.isMobile}
  <Drawer.Root bind:open>
    <Drawer.Content class="max-h-[85dvh] pb-[env(safe-area-inset-bottom)]">
      <Drawer.Header class="text-left">
        <Drawer.Title>{title}</Drawer.Title>
        {#if description}<Drawer.Description>{description}</Drawer.Description>{/if}
      </Drawer.Header>
      <div class="overflow-y-auto px-4 pb-4">{@render children()}</div>
    </Drawer.Content>
  </Drawer.Root>
{:else}
  <Dialog.Root bind:open>
    <Dialog.Content class="sm:max-w-[480px]">
      <Dialog.Header>
        <Dialog.Title>{title}</Dialog.Title>
        {#if description}<Dialog.Description>{description}</Dialog.Description>{/if}
      </Dialog.Header>
      {@render children()}
    </Dialog.Content>
  </Dialog.Root>
{/if}
```

---

## 5. Estado, Sincronização, PWA e Performance

### 5.1 Arquitetura de Estado em 3 Camadas

1. **Server State (`@tanstack/svelte-query`)**: única fonte de verdade para dados vindos de `/api/v1`.
   - **Query Keys estruturadas**: `['transactions', { accountId, categoryId, reviewOnly, q }]`, `['categories']`, `['budgets', month]`, `['summary', month]`.
   - **Política de `staleTime`**:
     - Categorias, tags e regras: `staleTime: 10 * 60 * 1000` (10 min; invalidadas apenas ao editar).
     - Extrato e resumos financeiros: `staleTime: 30 * 1000` (30 s) + `refetchOnWindowFocus: true`.
   - **Paginação por cursor**: `createInfiniteQuery` consumindo `next_cursor` da API para o Extrato.
2. **Global Client / UI State (Svelte 5 Runes em `.svelte.ts`)**: controla apenas estado efêmero da interface (drawer do Quick-Add aberto/fechado, mês selecionado no dashboard, status online/offline, fila de rascunhos). Em rotas que usem SSR, instanciado via `setContext`/`getContext` no `+layout.svelte` raiz para evitar vazamento de estado entre requisições.
3. **Local Component State**: `$state` e `$derived` locais para inputs, busca instantânea de categoria e animações.

### 5.2 Optimistic UI (Recategorização e Lançamento Instantâneo)

Operações frequentes no mobile (lançar gasto e recategorizar) **nunca aguardam o round-trip de rede** para refletir na tela:

```ts
// Exemplo conceitual em src/lib/api/queries/transactions.ts
export function useRecategorizeTransaction() {
  const queryClient = useQueryClient();

  return createMutation(() => ({
    mutationFn: async (input: {
      transactionId: string;
      categoryId: string;
    }) => {
      const { data, error } = await api.PATCH('/transactions/{transaction_id}/category', {
        params: { path: { transaction_id: input.transactionId } },
        body: {
          category_id: input.categoryId
        }
      });
      if (error) throw error; // RFC 7807 ProblemDetails
      return data;
    },
    onMutate: async (input) => {
      await queryClient.cancelQueries({ queryKey: ['transactions'] });
      const previous = queryClient.getQueriesData({ queryKey: ['transactions'] });

      // Atualiza imediatamente a transação em todas as páginas cacheadas
      queryClient.setQueriesData({ queryKey: ['transactions'] }, (old: any) =>
        patchTransactionCategoryInPages(old, input)
      );
      return { previous };
    },
    onError: (_err, _input, context) => {
      // Rollback automático em caso de falha na API
      context?.previous?.forEach(([key, data]) => queryClient.setQueryData(key, data));
      toast.error('Não foi possível atualizar a categoria. Alteração revertida.');
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['transactions'] });
      queryClient.invalidateQueries({ queryKey: ['budgets'] });
      queryClient.invalidateQueries({ queryKey: ['summary'] });
    }
  }));
}
```

Para **lançamentos rápidos**, o cliente gera um `UUIDv7` local usado simultaneamente como ID temporário otimista e header `Idempotency-Key`, evitando duplicidade em reenvios por instabilidade de rede móvel.

### 5.3 PWA (Progressive Web App) e Suporte Offline Básico

O fin4ncy é entregue como **PWA instalável** para oferecer experiência próxima à nativa em iOS e Android sem atrito de loja de aplicativos:

- **`manifest.webmanifest`**:
  - `display: "standalone"`, `orientation: "portrait"`, `start_url: "/"`, `theme_color` sincronizado com o tema ativo.
  - Ícones `192x192`, `512x512` e variante `maskable`.
  - **`shortcuts`** na tela inicial: *"Novo gasto IA"* (`/?action=quick-add`) e *"Falar com Copiloto"* (`/copilot`), permitindo abrir o Quick-Add direto do ícone do app.
- **Service Worker (`@vite-pwa/sveltekit` / Workbox)**:
  - **Precache**: app shell (HTML/JS/CSS), fontes e ícones essenciais.
  - **Runtime Cache**:
    - `GET /api/v1/categories` e `GET /api/v1/accounts`: *Stale-While-Revalidate* (disponíveis mesmo sem sinal).
    - `GET /api/v1/analytics/summary` e primeira página de `/api/v1/transactions`: *Network-First* com fallback de cache para leitura offline do último estado sincronizado.
  - **Segurança no logout**: ao encerrar sessão, o frontend limpa imediatamente o cache do TanStack Query, IndexedDB e caches de API do Service Worker para não expor dados financeiros em dispositivos compartilhados.
- **Fila de Rascunhos Offline (Outbox)**:
  - Se o usuário lançar um gasto sem conexão (`!navigator.onLine` ou erro de rede), a transação (texto natural ou formulário estruturado com `amount_cents`, `currency`, `category_id` opcional e `Idempotency-Key: UUIDv7`) é gravada no **IndexedDB**.
  - A UI exibe o item no topo do Extrato com `Badge` **"Aguardando conexão"**.
  - Ao recuperar conectividade (`window.addEventListener('online')` + Background Sync quando suportado), o worker drena a fila sequencialmente usando `Idempotency-Key` para garantir entrega exatamente uma vez.
- **Instalação Mobile**: captura o evento `beforeinstallprompt` (Android/Chrome) e exibe um card discreto após o usuário concluir seu 2º lançamento (no iOS Safari, mostra instrução contextual de 2 passos para "Adicionar à Tela de Início").

### 5.4 Virtualização, Performance, Temas e Acessibilidade

#### Virtualização de Listas Longas
- O Extrato agrupa transações por data (*"Hoje"*, *"Ontem"*, *"02 dez"*) em uma lista achatada de itens (`{ type: 'header', date } | { type: 'tx', data }`) virtualizada com **`@tanstack/svelte-virtual`**.
- `estimateSize`: `36px` para cabeçalhos de dia e `72px` para linhas de transação, com `overscan: 8`.
- Quando o último item virtualizado se aproxima do fim da lista (`remaining < 10`), dispara `fetchNextPage()` do `createInfiniteQuery` usando o `next_cursor` da API.

#### Performance e Percepção de Velocidade
- **Skeleton Loaders**: toda tela possui skeletons dedicados (`DashboardSkeleton`, `TransactionListSkeleton`, `BudgetSkeleton`) que reservam exatamente o espaço final, eliminando *Cumulative Layout Shift* (CLS).
- **Code-splitting e Lazy Loading**: gráficos (`LayerChart`), compressão de câmera e markdown do Copiloto são carregados sob demanda nas respectivas rotas/drawers, mantendo o bundle inicial enxuto (meta: `< 150 KB` gzip no carregamento inicial).
- **Prefetching**: `preloadData="hover"` / `tap` do SvelteKit nas abas da Bottom Nav e `queryClient.prefetchQuery` para o resumo do mês anterior/seguinte.

#### Dark / Light Mode
- Gerenciado por `mode-watcher` com 3 opções (`Sistema`, `Claro`, `Escuro`).
- Tokens semânticos dedicados no `app.css` garantem contraste adequado em ambos os temas:
  - `--color-income` (verde esmeralda ajustado para fundo claro e escuro)
  - `--color-expense` (vermelho/coral suave no dark mode para evitar vibração ocular)
  - `--color-ai` (violeta/índigo para badges e ações de IA)

#### Acessibilidade (WCAG 2.1 AA)
- **Alvos de toque**: mínimo obrigatório de **`44x44px`** (`min-h-11 min-w-11`) em todos os botões, itens da Bottom Bar, badges interativos de recategorização e chips removíveis.
- **Contraste e Daltonismo**: contraste mínimo `4.5:1` para texto normal e `3:1` para componentes/gráficos; receitas, despesas e alertas de orçamento combinam cor + sinal (`+` / `-`) + ícone + texto descritivo (`sr-only` quando necessário).
- **Leitores de tela e Teclado**:
  - Primitivos `Bits UI` garantem *focus trap*, fechamento via `Esc` e atributos `aria-modal`/`role="dialog"`.
  - Regiões `aria-live="polite"` para tokens em streaming do Copiloto, toasts `Sonner` e resultados de parsing da IA.
  - Gestos mobile (como *swipe* em transação) sempre possuem alternativa equivalente em 1 toque (botão de ação ou menu).
  - Respeito estrito a `@media (prefers-reduced-motion: reduce)`, desabilitando transições longas e animações de mola nos drawers.
