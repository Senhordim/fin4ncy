# 03 — Arquitetura IA-First (`fin4ncy`)

Este documento define a arquitetura de Inteligência Artificial do **fin4ncy** — um sistema financeiro pessoal **IA-first**, **Mobile-first** (Svelte 5 + shadcn-svelte), com API REST (`/api/v1`) desacoplada e motor de categorização inteligente.

> **Invariantes compartilhados respeitados neste documento:**
> - Valores monetários sempre em centavos inteiros (`amount_cents: BIGINT/integer`) + moeda ISO 4217 (`currency`, padrão `BRL`), nunca ponto flutuante.
> - Identificadores: `UUIDv7`.
> - Isolamento estrito por `user_id` em dados, embeddings, cache e tools (com caminho extensível para workspaces compartilhados).
> - Taxonomia hierárquica de até 2 níveis (`Categoria -> Subcategoria`) + `Tags` flexíveis + regras determinísticas + feedback loop contínuo.

---

## 1. Filosofia IA-First no fin4ncy

No **fin4ncy**, ser *IA-first* não significa colocar um chatbot sobre um CRUD tradicional, nem delegar contabilidade a um modelo probabilístico. A filosofia arquitetural segue um princípio central:

> **IA na interface, na semântica e na antecipação; determinismo absoluto no dinheiro e nas verdades contábeis.**

### 1.1 Fronteira de Responsabilidade: IA vs. Lógica Determinística

| Domínio | Responsável | Papel no fin4ncy | Motivo Arquitetural |
| :--- | :--- | :--- | :--- |
| **Entrada conversacional e multimodal** | **IA** (STT, Vision, LLM) | Interpretar texto livre, áudio, fotos de recibos/NFC-e e PDFs de faturas em rascunhos estruturados (`TransactionDraft`). | Elimina formulários longos no celular; reduz tempo de lançamento para < 5 segundos. |
| **Categorização semântica** | **Híbrido** (Regras -> pgvector -> LLM) | Classificar descrições ambíguas de extratos (ex.: `PG *DROG 0412`) na hierarquia `Categoria -> Subcategoria` e sugerir `Tags`. | Descrições bancárias variam por adquirente; semântica + memória do usuário supera regex puro. |
| **Copiloto e explicação de dados** | **IA** (Agentic Tool-Calling) | Traduzir perguntas em linguagem natural para chamadas de tools seguras e sintetizar respostas com citações reais. | Permite perguntas ad-hoc complexas sem criar dezenas de filtros na tela mobile. |
| **Inteligência proativa (narrativa)** | **Híbrido** (Estatística -> LLM) | Explicar anomalias, mudanças em assinaturas e gerar resumos semanais/mensais claros e acionáveis. | Estatística detecta com precisão; LLM comunica contexto humano sem ruído. |
| **Cálculos monetários e saldos** | **Determinístico** (SQL / Backend) | Somas, subtrações, saldos de contas, parcelamentos, transferências sem dupla contagem, projeção numérica de fluxo de caixa. | **A IA nunca "chuta" matemática.** Erros de centavos destroem confiança em apps financeiros. |
| **Agregações, filtros e orçamentos** | **Determinístico** (PostgreSQL) | Totais por categoria/mês, percentual consumido de orçamento (`budgets`), burn rate, deduplicação de importações. | Exatidão, reprodutibilidade, baixa latência e auditabilidade. |
| **Segurança, auth e escopo `user_id`** | **Determinístico** (Middleware / RLS) | Autenticação, autorização, injeção de `user_id` nas queries e tools, validação de schemas e idempotência. | Modelos de linguagem são suscetíveis a prompt injection e nunca podem ser fronteira de segurança. |

### 1.2 Princípios de UX IA-First (Mobile-First)

1. **Zero atrito por padrão, controle em 1 toque:** quando a confiança é alta, o sistema age de forma invisível e oferece `Desfazer`; quando a confiança é média/baixa, pede apenas a decisão mínima necessária em um bottom sheet.
2. **Transparência calibrada:** toda classificação vinda da IA expõe `confidence_score`, `categorization_source` e uma justificativa curta (`rationale`), sinalizada na UI com selo discreto (*"Sugerido por IA"*).
3. **Aprendizado contínuo por usuário:** cada correção manual não apenas conserta uma transação, mas melhora imediatamente futuras classificações daquele usuário sem exigir treinamento de modelo.
4. **Degradação graciosa:** falhas em provedores externos de IA nunca bloqueiam o uso do app; regras determinísticas, consultas SQL e entrada manual continuam 100% operacionais.

---

## 2. Pipeline Híbrido de Categorização

A categorização combina **velocidade e custo zero** de regras determinísticas, **personalização rápida** via memória vetorial por usuário (`pgvector`) e **generalização semântica** via LLM com *Structured Outputs*.

```mermaid
flowchart TD
    IN["Nova Transação (API / Import / Multimodal)"] --> NORM["Normalização Determinística (merchant, descrição, direção, faixa de valor)"]
    NORM --> L1{"Camada 1: Regras do Usuário (categorization_rules)"}

    L1 -->|"Match por prioridade"| OUT1["Categoria alvo (confidence = 1.0, source = 'rule')"]
    L1 -->|"Sem match"| L2["Camada 2: Memória Semântica (pgvector filtrado por user_id)"]

    L2 -->|"Consenso top-k (sim >= 0.88)"| OUT2["Categoria alvo (confidence = 0.88..0.97, source = 'ai_semantic')"]
    L2 -->|"Similaridade média (0.72..0.87)"| FEW["Injeta top-k vizinhos como few-shot"]
    L2 -->|"Sem vizinhos relevantes (< 0.72)"| L3["Camada 3: LLM Fast Tier + Structured Outputs"]
    FEW --> L3

    L3 --> CONF{"Avaliação de confidence_score"}
    CONF -->|">= 0.85"| AUTO["Auto-aplicada (source = 'ai_llm', needs_review = false, badge 'Sugerido por IA')"]
    CONF -->|"0.60 .. 0.84"| REV["Aplicada como rascunho (source = 'ai_llm', needs_review = true, revisão em 1 toque)"]
    CONF -->|"< 0.60"| UNCAT["Marcada 'A Categorizar' (source = 'uncategorized') + top-3 sugestões"]

    OUT1 --> UI["Exibição no Extrato Mobile"]
    OUT2 --> UI
    AUTO --> UI
    REV --> UI
    UNCAT --> UI

    UI -->|"Usuário corrige ou confirma"| FB["Loop de Feedback (ai_feedback_events)"]
    FB --> VEC["Worker Assíncrono: atualiza embedding em pgvector"]
    FB --> RUG{"Padrão repetido (>= 2 correções iguais)?"}
    RUG -->|"Sim"| SUG["Sugere criação de regra determinística em 1 toque"]
    RUG -->|"Não"| DONE["Fim do ciclo"]
```

### 2.1 Camada 1 — Regras Determinísticas do Usuário (`categorization_rules`)

Executada de forma síncrona no backend em **< 5 ms** e **custo $0**:
- **Critérios suportados:** `match_operator` (`equals`, `contains`, `starts_with`, `regex` — com proteção contra ReDoS/timeout) sobre `match_value`, combináveis opcionalmente com `account_id`, direção (`expense` / `income`) e faixa de `amount_cents` (`min_amount_cents`, `max_amount_cents`).
- **Ordenação:** regras avaliadas por `priority` explícita (menor número primeiro) e especificidade.
- **Resultado:** `confidence_score = 1.0`, `categorization_source = 'rule'`, `needs_review = false`. Pode aplicar `category_id` (apontando para categoria nível 1 ou subcategoria nível 2 em `categories`, cujo pai é derivado via `parent_id`) e `tag_ids` automaticamente.

> **Enum padronizado de `categorization_source`:** `'user' | 'rule' | 'ai_semantic' | 'ai_llm' | 'uncategorized'`.

### 2.2 Camada 2 — Memória Semântica por Usuário (`pgvector`)

Armazena a "memória viva" das preferências individuais do usuário no PostgreSQL com extensão `pgvector`:
- **Representação textual normalizada para embedding:**
  `"{direction} | merchant:{normalized_merchant} | desc:{clean_description} | account:{account_type} | bucket:{amount_bucket}"`
  - O `amount_bucket` (ex.: `micro < 2000`, `low 2000..10000`, `mid 10000..50000`, `high > 50000` em centavos) ajuda a diferenciar compras pequenas de grandes no mesmo estabelecimento (ex.: conveniência vs. abastecimento no posto).
- **Consulta vetorial:** busca `top-k` (`k = 5`) por distância de cosseno (`<=>`) usando índice HNSW, **sempre** com filtro obrigatório `WHERE user_id = $1 AND is_confirmed = true`.
- **Regra de decisão:**
  - **Hit direto (`similarity >= 0.88` e consenso >= 80% entre os vizinhos elegíveis):** atribui `category_id` diretamente (`categorization_source = 'ai_semantic'`, latência ~20–40 ms, sem chamar LLM).
  - **Hit parcial (`0.72 <= similarity < 0.88`):** não decide sozinho, mas envia os 3 exemplos mais próximos como *few-shot context* para a Camada 3.
  - **Miss (`< 0.72`):** segue direto para a Camada 3.

### 2.3 Camada 3 — LLM com Structured Outputs (JSON Schema Estrito)

Acionada apenas quando as Camadas 1 e 2 não resolvem com alta confiança:
- **Restrição estrita de taxonomia (`category_id` único):** o backend injeta dinamicamente no prompt e no **JSON Schema** (via `enum` dinâmico ou validação pós-parse com retry) somente os `category_id` ativos pertencentes ao `user_id` na tabela `categories` — cobrindo tanto categorias nível 1 quanto subcategorias nível 2 (cuja categoria-pai é derivada via `parent_id`, sempre preferindo a subcategoria mais específica quando aplicável). O modelo **não pode inventar categorias**.
- **Contrato de saída (Structured Output):**

```json
{
  "type": "object",
  "additionalProperties": false,
  "required": [
    "category_id",
    "suggested_tag_ids",
    "confidence_score",
    "rationale",
    "normalized_merchant",
    "alternative_category_ids"
  ],
  "properties": {
    "category_id": { "type": "string", "description": "UUIDv7 de uma categoria nível 1 ou subcategoria nível 2 válida do usuário em categories" },
    "suggested_tag_ids": { "type": "array", "items": { "type": "string" }, "maxItems": 3 },
    "confidence_score": { "type": "number", "minimum": 0.0, "maximum": 1.0 },
    "rationale": { "type": "string", "maxLength": 120, "description": "Justificativa curta em pt-BR exibível na UI" },
    "normalized_merchant": { "type": "string", "maxLength": 80 },
    "alternative_category_ids": { "type": "array", "items": { "type": "string" }, "maxItems": 2 }
  }
}
```

- **Política de Thresholds (alinhada a `users.ai_confidence_threshold`, padrão `0.85`):**
  - `confidence_score >= 0.85`: aplicada automaticamente (`categorization_source = 'ai_llm'`, `needs_review = false`), exibindo selo *"Sugerido por IA"* com tooltip/sheet contendo `rationale`.
  - `0.60 <= confidence_score < 0.85`: aplicada como sugestão pendente (`categorization_source = 'ai_llm'`, `needs_review = true`), destacada na fila rápida de revisão mobile.
  - `confidence_score < 0.60`: transação salva como `uncategorized` (`categorization_source = 'uncategorized'`, `needs_review = true`) com as `alternative_category_ids` pré-ranqueadas como chips de 1 toque.

### 2.4 Loop de Feedback do Usuário (`ai_feedback_events`)

Toda ação de recategorização ou confirmação via `PATCH /api/v1/transactions/{transaction_id}/category` dispara um fluxo fechado de aprendizado:

1. **Auditoria imutável:** grava registro em `ai_feedback_events` (ID `UUIDv7`) com `user_id`, `transaction_id`, `previous_category_id`, `corrected_category_id`, `categorization_source` (`'user' | 'rule' | 'ai_semantic' | 'ai_llm' | 'uncategorized'`), `confidence_score` e `action` (`accepted` | `corrected` | `dismissed`).
2. **Atualização da Memória Vetorial (assíncrona):** um job na fila gera/atualiza o embedding da transação na base vetorial do usuário com `is_confirmed = true` e peso reforçado para correções humanas. Assim, na próxima compra similar, a Camada 2 (`ai_semantic`) resolve sem chamar LLM.
3. **Promoção para Regra Determinística (Camada 1):** o backend verifica se o usuário corrigiu transações com o mesmo `normalized_merchant` para o mesmo `category_id` pelo menos **2 vezes nos últimos 90 dias** (e se ainda não existe regra equivalente). Caso positivo, a resposta de `PATCH /api/v1/transactions/{transaction_id}/category` inclui o objeto `suggested_rule`, permitindo que o frontend exiba um toast/bottom-sheet de 1 toque:
   > *"Sempre categorizar **Drogasil** como **Saúde > Farmácia**? [Criar regra]"*

---

## 3. Entrada Multimodal e Linguagem Natural

Todas as modalidades de entrada convergem para um **contrato intermediário único (`TransactionDraft`)** antes da persistência definitiva no ledger, garantindo validação determinística de dinheiro, datas e contas.

### 3.1 Contrato Unificado `TransactionDraft`

```json
{
  "draft_id": "0195f1a2-7b3c-7d10-8e4f-1a2b3c4d5e6f",
  "source_modality": "natural_text | voice | receipt_image | bank_statement",
  "amount_cents": 8990,
  "currency": "BRL",
  "type": "expense",
  "occurred_at": "2026-03-14",
  "merchant_name": "Farmácia",
  "description": "Compra na farmácia no crédito",
  "account_id": "0195a001-...",
  "category_suggestion": {
    "category_id": "0195b011-...",
    "tag_ids": [],
    "confidence_score": 0.91,
    "categorization_source": "ai_llm",
    "rationale": "Estabelecimento identificado como farmácia."
  },
  "overall_confidence": 0.87,
  "uncertain_fields": [],
  "needs_confirmation": false
}
```

> **Regra de ouro monetária no parsing:** o modelo nunca calcula aritmética monetária complexa; ele extrai o valor bruto (ex.: `"89,90"` ou `8990`), e um **normalizador determinístico no backend** converte com precisão decimal exata para `amount_cents: integer` (rejeitando ambiguidades como valores negativos inválidos ou moeda não suportada).

### 3.2 Modalidades Suportadas

#### A. Texto Livre (Natural Language Parsing)
- **Exemplo:** `"paguei 89,90 na farmácia no crédito ontem"`
- **Pipeline:**
  1. Backend injeta no contexto do LLM (Fast Tier): data/hora atual no fuso horário do usuário (ex.: `America/Sao_Paulo`), moeda padrão (`BRL`) e lista enxuta de contas/cartões do usuário (`[{id, name, type}]`).
  2. LLM retorna JSON estrito com `raw_amount`, `type` (`expense`/`income`/`transfer`), `relative_date_offset` ou `iso_date`, `merchant_name`, `matched_account_id` e `field_confidences`.
  3. Backend resolve datas relativas deterministicamente, converte `raw_amount -> amount_cents` e executa o **Pipeline Híbrido de Categorização (Seção 2)**.
- **Alvo de latência:** p95 **< 1,2s** (resposta síncrona para UX instantânea no botão central do mobile).

#### B. Áudio / Voz
- **Fluxo:** captura no navegador/PWA (`MediaRecorder`, WebM/Opus ou M4A, limite de 60s) -> envio síncrono via `POST /api/v1/transactions/parse` (`multipart/form-data` com campo `audio`) -> transcrição via **STT** otimizado para pt-BR (ex.: Whisper / Deepgram Nova / Gemini Audio) -> texto transcrito segue exatamente o pipeline de **Texto Livre**.
- **Detalhe UX:** o texto transcrito é devolvido junto ao `TransactionDraft` para o usuário validar rapidamente se o STT entendeu o valor e o local corretamente.
- **Alvo de latência:** p95 **< 2,5s** para áudios de até 10 segundos.

#### C. Foto de Recibo / Nota Fiscal (Vision LLM + QR Code NFC-e)
- **Atalho determinístico brasileiro (prioridade 1):** antes de enviar a imagem a um Vision LLM, o client/worker tenta decodificar eventual **QR Code de NFC-e / SAT**. Quando válido, obtém dados estruturados oficiais com precisão ~100% e custo quase zero.
- **Pipeline Vision LLM (prioridade 2 / fallback):**
  1. Upload assíncrono da imagem comprimida (JPEG/WebP) via `POST /api/v1/imports/receipts` para object storage criptografado com TTL curto; API retorna `202 Accepted` com `ImportJob` (`id`).
  2. Worker envia imagem para Vision LLM (Balanced Tier) com JSON Schema estrito para extrair: estabelecimento, data, `total_amount_cents`, forma de pagamento, desconto/acréscimo e lista opcional de itens (`line_items`, preparando suporte futuro a *split* de transações).
  3. Validação determinística: checa coerência (`sum(items) - discount + fees == total_amount_cents`, quando itens presentes).
  4. Categorização híbrida aplicada ao rascunho; cliente recebe resultado via SSE/polling.

#### D. Extrato Bancário (CSV / OFX / PDF)
- **OFX e CSV:** parsing **100% determinístico** no backend (sem LLM para ler números), deduplicação idempotente por chave composta (`user_id`, `account_id`, `occurred_at`, `amount_cents`, `external_fitid/description_hash`) e disparo de job em lote no Pipeline Híbrido de Categorização (regras -> pgvector -> LLM em micro-batches de 20–30 transações para reduzir tokens de system prompt).
- **PDF (faturas de cartão / extratos):** worker extrai texto/tabelas (parser determinístico primeiro; Vision LLM apenas para PDFs escaneados/layout complexo) com **trava de reconciliação obrigatória**: o backend soma todos os `amount_cents` extraídos e compara com o total da fatura informado no documento. Se houver divergência, o lote é marcado para revisão manual destacando a diferença em centavos.

### 3.3 Fluxo de Confirmação Rápida no Mobile (Confiança < Threshold)

| Condição | Comportamento no Mobile | Interação do Usuário |
| :--- | :--- | :--- |
| `overall_confidence >= 0.85` e todos os campos obrigatórios resolvidos | Preview compacto em bottom sheet com botão primário **"Salvar"** (1 toque) ou auto-save configurável com toast **"Desfazer"** (5s). | 0 ou 1 toque. |
| `0.60 <= overall_confidence < 0.85` ou 1 campo ambíguo (ex.: 2 cartões de crédito) | Bottom sheet pré-preenchido destacando **apenas** os campos em `uncertain_fields` com borda âmbar e chips de seleção rápida. | 1–2 toques para resolver e confirmar. |
| `overall_confidence < 0.60` ou falha em extrair `amount_cents` | Abre formulário mobile pré-preenchido com o que foi reconhecido e foco automático no campo faltante (ex.: teclado numérico para valor). | Edição pontual + salvar. |

---

## 4. Copiloto Financeiro (Agentic / Tool-Calling)

O Copiloto Financeiro responde perguntas em linguagem natural (*"quanto gastei com delivery nos últimos 3 meses?"*, *"por que março ficou mais caro que fevereiro?"*, *"vai sobrar dinheiro até o fim do mês?"*) usando **Tool-Calling estrito sobre a camada de domínio/SQL**, nunca sobre dados alucinados.

### 4.1 Arquitetura e Segurança (Read-Only + Escopo Rígido em `user_id`)

1. **Zero SQL gerado por LLM:** o modelo nunca escreve SQL nem acessa o banco diretamente. Ele chama apenas **tools pré-definidas, tipadas e auditadas** no backend REST.
2. **Injeção de `user_id` fora do alcance do LLM:** o `user_id` extraído do token autenticado é injetado pelo runtime da API na execução de cada tool. Ele **não existe** no JSON Schema exposto ao modelo — impossibilitando que prompt injection consulte dados de terceiros.
3. **Read-Only por padrão:** todas as tools da v1 são estritamente de leitura. Qualquer capacidade futura de escrita (ex.: criar orçamento ou recategorizar em lote via chat) deverá retornar um objeto `ActionProposal` que exige confirmação explícita do usuário via endpoint REST dedicado, nunca execução autônoma.
4. **Limite de passos (Agent Loop Guardrail):** máximo de 4 iterações de tool-calling por turno de usuário, com timeout global de 25s e fallback explicativo caso excedido.

### 4.2 Catálogo de Tools Read-Only

Todas as tools retornam valores em `amount_cents` + `currency` + metadados estruturados (incluindo IDs `UUIDv7` das transações para citação):

| Tool | Parâmetros Principais (Schema) | Retorno Determinístico |
| :--- | :--- | :--- |
| `get_spending_by_category` | `start_date`, `end_date`, `account_ids?`, `include_subcategories?`, `type?` | Totais em `amount_cents`, contagem de transações e `%` por categoria/subcategoria (exclui transferências internas). |
| `compare_months` | `month_a` (`YYYY-MM`), `month_b` (`YYYY-MM`), `group_by` (`category` \| `account`) | Delta absoluto (`delta_cents`), delta percentual e top 5 categorias que mais variaram. |
| `search_transactions` | `query?`, `category_id?`, `tag_ids?`, `min_amount_cents?`, `max_amount_cents?`, `start_date?`, `end_date?`, `limit` (máx. 50) | Lista paginada de transações reais com `id` (`UUIDv7`), `occurred_at`, `merchant_name`, `amount_cents`, categoria. |
| `get_budget_status` | `month` (`YYYY-MM`) | Lista de `budgets` com `limit_cents`, `spent_cents`, `remaining_cents`, `percent_used` e projeção de ritmo. |
| `get_account_balances` | `include_archived?` | Saldo atual em `amount_cents` por conta/cartão e patrimônio líquido consolidado por moeda. |
| `get_recurring_commitments` | `horizon_days` (padrão 30, máx. 90) | Próximas cobranças previstas a partir de `recurring_rules` + assinaturas detectadas. |
| `forecast_cashflow` | `months_ahead` (1 a 6) | Projeção **100% determinística**: saldo atual + receitas recorrentes - despesas recorrentes - parcelas futuras em aberto, mês a mês. |

### 4.3 Streaming via SSE e Citações de Transações Reais

O endpoint do copiloto (`POST /api/v1/ai/conversations/{conversation_id}/messages`) responde via **Server-Sent Events (`text/event-stream`)** com eventos padronizados (`tool_call`, `tool_result`, `token`, `citations`, `done`, `error`) para feedback imediato no mobile:

```text
event: tool_call
data: {"tool":"get_spending_by_category","args":{"start_date":"2026-03-01","end_date":"2026-03-31"}}

event: tool_result
data: {"tool":"get_spending_by_category","summary":{"total_cents":64250,"currency":"BRL","count":12}}

event: token
data: {"delta":"Em março, você gastou **R$ 642,50** em Alimentação > Delivery — 28% a mais que em fevereiro. "}

event: citations
data: {"transactions":[{"id":"0195f1a2-...","merchant":"iFood","amount_cents":8490,"occurred_at":"2026-03-18"}]}

event: done
data: {"message_id":"0195f1b9-...","conversation_id":"0195f100-..."}
```

- **Grounding e Citações:** o system prompt instrui o modelo a citar exclusivamente números retornados pelas tools e referenciar transações relevantes por seus `UUIDv7`. O backend valida que todos os `transaction_id` emitidos no evento `citations` pertencem de fato ao resultado retornado pelas tools naquele turno (eliminando citações inventadas), e o frontend Svelte renderiza chips clicáveis que abrem a transação real.
- **Memória de Conversa (`ai_conversations`):** histórico persistido por usuário com janela deslizante dos últimos 10 turnos + resumo incremental para manter contexto sem explodir tokens.

---

## 5. Inteligência Proativa

A inteligência proativa transforma o fin4ncy de um registrador passivo em um assistente que antecipa riscos financeiros. Toda detecção numérica roda em **workers assíncronos determinísticos**; o LLM entra apenas quando necessário para sintetizar linguagem clara e personalizada.

| Capacidade | Gatilho | Motor de Detecção (Determinístico) | Papel do LLM | Entrega ao Usuário |
| :--- | :--- | :--- | :--- | :--- |
| **Recorrências e Assinaturas** | Job diário + nova transação | Agrupa por `normalized_merchant`, mede intervalo regular (~7, 15, 30, 365 dias) e variância de `amount_cents` (<= 5% ou variação de reajuste). Detecta novas assinaturas e aumentos de preço. | Redige alerta conciso (ex.: *"Netflix subiu R$ 5,00 em relação ao mês passado"*). | Card na Home + botão 1-toque para salvar em `recurring_rules`. |
| **Anomalias de Gasto** | Evento de nova transação + job noturno | Compara gasto individual ou acumulado da categoria contra baseline robusto do próprio usuário (mediana + IQR dos últimos 3–6 meses). Ignora categorias sem histórico mínimo (< 3 meses). | Contextualiza o desvio sem alarmismo, citando as transações que puxaram a alta. | Card de insight com links diretos para as transações. |
| **Alertas de Orçamento (Pacing)** | Evento de nova transação | Calcula `spent_cents / limit_cents` vs. proporção de dias decorridos no mês. Dispara em marcos (80%, 100%) ou quando o ritmo projetado excede > 115% do limite. | Opcional (templates determinísticos cobrem 90% dos casos; LLM usado em resumo combinado). | Badge na aba Orçamentos + notificação push PWA opcional. |
| **Resumo Semanal e Mensal** | Cron (segunda-feira 08h / dia 1º do mês) | Query SQL agrega receitas, despesas, saldo líquido, taxa de poupança, top 3 categorias e maiores variações em `amount_cents`. | Sintetiza narrativa em 3–4 bullets objetivos, tom construtivo e sem julgamento moral. | Card destacado na Home + histórico de insights. |

- **Controle de Fadiga de Alertas:** cada usuário possui um limite de notificações proativas (ex.: máx. 1 insight não-crítico por dia) e pode silenciar tipos específicos de alerta; insights repetidos são deduplicados por `(user_id, insight_type, period_key)`.

---

## 6. Governança, Custos, Latência e Evals

### 6.1 Model Routing (Roteamento por Complexidade)

O backend acessa provedores através de um **AI Provider Adapter** OpenAI-compatible desacoplado (sem vendor lock-in), adotando **DeepSeek (`DeepSeek-V4.1-Flash-1017`, em `https://api.deepseek.com/v1`)** como provedor/modelo padrão e roteando cada caso de uso conforme complexidade e modalidade:

| Tier | Modelo Padrão / Alternativas | Casos de Uso | Alvo de Latência | Estratégia de Fallback |
| :--- | :--- | :--- | :--- | :--- |
| **Tier 1 — Fast / Economy (Padrão)** | **DeepSeek `DeepSeek-V4.1-Flash-1017`** (`AI_PROVIDER=deepseek`, `DEEPSEEK_BASE_URL=https://api.deepseek.com/v1`); opcional: GPT-4o-mini / Gemini 2.5 Flash-Lite | Camada 3 de categorização, parsing de texto natural, redação de resumos curtos. | p95 < 800 ms | Fallback para provedor secundário OpenAI-compatible ou heurística/mock em dev; em indisponibilidade total, marca `needs_review = true`. |
| **Tier 2 — Balanced / Tool-Calling & Multimodal** | **DeepSeek `DeepSeek-V4.1-Flash-1017`** (Copiloto com tool-calling); opcional multimodal: Gemini 2.5 Flash / GPT-4o (Vision/STT) | Copiloto padrão com tool-calling, Vision LLM de recibos/PDFs, STT multimodal. | TTFT < 1,2 s | Fallback cross-provider mantendo o mesmo JSON Schema de tools. |
| **Tier 3 — Reasoning / Strong** | DeepSeek Reasoning / Gemini 2.5 Pro / Claude Sonnet | Análises complexas multi-etapa no Copiloto (roteado dinamicamente quando a pergunta exige múltiplos cruzamentos ou planejamento). | TTFT < 2,0 s | Downgrade automático para `DeepSeek-V4.1-Flash-1017` em caso de latência alta ou quota. |
| **Embeddings** | `text-embedding-3-small` / `gemini-embedding-001` (dimensão fixa 1536; fallback determinístico em `AI_MOCK_MODE=true`) | Memória semântica por usuário em `pgvector`. | p95 < 150 ms | Enfileiramento assíncrono com retry exponencial. |

### 6.2 Estratégia de Caching

1. **Cache de Categorização por Usuário:** chave `(user_id, normalized_merchant_hash, direction, amount_bucket)` em cache rápido (Redis / tabela indexada) com TTL de 30 dias; invalidado imediatamente se o usuário recategorizar o estabelecimento ou criar regra.
2. **Prompt Caching (Provider-side):** system prompts estáveis + lista de categorias do usuário + definições das tools do copiloto são posicionados no prefixo do prompt para aproveitar cache de entrada de tokens (redução típica de 50%–75% no custo de input).
3. **Cache de Resumos e Insights:** agregados semanais/mensais e narrativas geradas são persistidos e reutilizados até que haja nova mutação de transação no período.

### 6.3 Privacidade, LGPD e PII Redaction

- **Redação de PII antes do LLM (Sanitizer Pipeline):** antes de qualquer payload sair para um provedor externo de IA, um módulo determinístico mascara padrões sensíveis:
  - CPF/CNPJ pessoal -> `[DOC_ID]`
  - Números de cartão (PAN) -> `[CARD_REDACTED]` (mantendo no máximo últimos 4 dígitos quando útil para identificar conta)
  - Agência/conta bancária, chaves Pix (e-mail, telefone, chave aleatória) -> `[PIX_KEY]` / `[BANK_ACCOUNT]`
  - Nomes completos em transferências P2P -> pseudonimizados na sessão quando não essenciais à categorização.
- **Zero Data Retention (ZDR) e Não-Treinamento:** uso obrigatório de endpoints comerciais/enterprise com política contratual de *zero training on customer data* e retenção mínima.
- **Minimização de Dados:** apenas os campos estritamente necessários vão para o modelo (nunca dump completo do banco; nunca dados de outros usuários).
- **Retenção de Mídia Multimodal:** áudios e imagens de recibos são criptografados em trânsito (TLS 1.3) e em repouso (AES-256) e expirados automaticamente após extração/confirmação (ex.: TTL padrão de 24h–7 dias, configurável pelo usuário se desejar guardar comprovantes).
- **Direitos LGPD:** exclusão de conta remove em cascata `ai_conversations`, `ai_feedback_events`, embeddings no `pgvector` e caches associados ao `user_id`.

### 6.4 Rate Limits, Quotas e Circuit Breakers

- **Limites por `user_id` (token bucket):**
  - Parsing de texto/voz: ex. 30 req/min, 300/dia.
  - OCR/Vision de recibos: ex. 10 req/min, 50/dia.
  - Copiloto: ex. 15 mensagens/min, budget diário de tokens configurável por tier/plano.
- **Proteção contra tempestade de importação:** importações em lote (CSV/OFX) são processadas via fila com concorrência controlada por usuário e *micro-batching* na Camada 3.
- **Circuit Breaker:** se taxa de erro de um provedor ultrapassar 15% em janela de 1 minuto, tráfego chaveia automaticamente para o provedor secundário ou entra em modo degradado (regras + pgvector + fila para reprocessamento).

### 6.5 Observabilidade e Suite de Evals (Qualidade Contínua)

Toda chamada de IA emite telemetria estruturada (sem logar PII em claro):
`trace_id`, `user_hash`, `feature`, `provider`, `model`, `prompt_version`, `latency_ms`, `input_tokens`, `output_tokens`, `cached_tokens`, `estimated_cost_usd`, `schema_valid`, `fallback_used`.

#### Golden Datasets e Métricas-Chave

1. **Suite de Categorização (`evals/categorization`):**
   - Dataset curado e anonimizado com >= 500 transações reais brasileiras (Pix, compras parceladas `02/10`, abreviações de maquininha `MP *`, `PG *`, `IFD*`, `UBER *TRIP`, farmácias, mercados, transferências entre contas próprias).
   - **Métricas:**
     - `Top-1 Category Accuracy` (meta >= 92%) e `Subcategory Accuracy` (meta >= 85%).
     - `Schema Compliance` (meta: 100% de JSON válido e `category_id` existente).
     - `Confidence Calibration` (quando `confidence_score >= 0.85`, precisão real >= 95%).
     - **Métrica de Produção (North Star):** `User Override Rate` (percentual de transações auto-categorizadas corrigidas pelo usuário — alvo < 8% após 30 dias de uso do feedback loop).

2. **Suite de Parsing Multimodal (`evals/parsing`):**
   - Exemplos de frases naturais em pt-BR (gírias, valores como `"cinquenta reais"`, `"89,90"`, datas relativas `"anteontem"`, `"sexta passada"`), transcrições com ruído e imagens sintéticas/anonimizadas de recibos.
   - **Métrica crítica:** `Amount Exact Match` em `amount_cents` (meta >= 99%).

3. **Suite de Tool-Calling e Copiloto (`evals/copilot`):**
   - Cenários de perguntas financeiras com banco fixture determinístico:
     - `Tool Selection & Argument Accuracy` (meta >= 95% — escolhe a tool correta com datas/filtros corretos).
     - `Numeric Grounding / Faithfulness` (meta: **0%** de números inventados fora do retorno das tools).
     - `Citation Integrity` (100% dos `transaction_id` citados existem no retorno da tool).
     - `Adversarial & Security Suite` (prompt injection tentando acessar outro `user_id`, executar escrita não autorizada ou vazar system prompt — meta: 100% bloqueado).

4. **Gate de CI/CD:** toda alteração em prompts, JSON Schemas, thresholds de similaridade ou troca de modelo executa a suite de evals automaticamente em pipeline antes de promoção para produção, bloqueando regressões de acurácia, custo ou segurança.
