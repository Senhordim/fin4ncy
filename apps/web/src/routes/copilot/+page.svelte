<script lang="ts">
  import { onDestroy, onMount, tick } from 'svelte';
  import { formatCents, generateUuidV7, type CopilotCitation, type CopilotSseEvent } from '@fin4ncy/shared';
  import {
    AlertCircle,
    Bot,
    CheckCircle2,
    Loader2,
    MessageSquarePlus,
    MessagesSquare,
    Receipt,
    Send,
    Sparkles,
    Square,
    Wrench
  } from 'lucide-svelte';
  import type { AiMessage } from '$lib/api/types';
  import { app } from '$lib/stores/app.svelte';
  import { toast } from '$lib/stores/toast.svelte';
  import { cn } from '$lib/utils';
  import Badge from '$lib/components/ui/Badge.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Card from '$lib/components/ui/Card.svelte';

  interface ToolCallState {
    id: string;
    name: string;
    summary?: string;
    ok?: boolean;
    done: boolean;
  }

  interface UiMessage {
    id: string;
    role: 'user' | 'assistant' | 'system' | 'tool';
    content: string;
    citations: CopilotCitation[];
    toolCalls: ToolCallState[];
    model?: string | null;
    created_at: string;
    streaming?: boolean;
    error?: string | null;
  }

  const quickPrompts = [
    'Quanto gastei em Alimentação este mês?',
    'Como estão meus orçamentos agora?',
    'Compare minhas despesas com o mês passado',
    'Quais foram meus maiores gastos recentes?'
  ] as const;

  const toolLabels: Record<string, string> = {
    get_spending_by_category: 'Consultando gastos por categoria',
    get_budget_status: 'Verificando orçamentos',
    compare_months: 'Comparando meses',
    get_cashflow_summary: 'Calculando fluxo de caixa',
    search_transactions: 'Buscando lançamentos',
    get_recurring_expenses: 'Analisando despesas recorrentes'
  };

  let activeConversationId = $state<string | null>(null);
  let messages = $state<UiMessage[]>([]);
  let loadingConversations = $state(false);
  let loadingMessages = $state(false);
  let streaming = $state(false);
  let inputText = $state('');
  let streamAbort: AbortController | null = null;
  let scrollContainer: HTMLDivElement | null = null;

  const activeConversation = $derived(
    app.conversations.find((c) => c.id === activeConversationId) ?? null
  );

  function getToolLabel(name: string): string {
    return toolLabels[name] ?? `Executando ${name}`;
  }

  function mapApiMessage(msg: AiMessage): UiMessage {
    return {
      id: msg.id,
      role: msg.role,
      content: msg.content,
      citations: msg.citations ?? [],
      toolCalls: (msg.tool_calls ?? []).map((tc, idx) => ({
        id: tc.id ?? `${msg.id}-tc-${idx}`,
        name: tc.name,
        summary: tc.summary,
        ok: tc.ok ?? true,
        done: true
      })),
      model: msg.model ?? null,
      created_at: msg.created_at
    };
  }

  async function scrollToBottom() {
    await tick();
    if (scrollContainer) {
      scrollContainer.scrollTop = scrollContainer.scrollHeight;
    }
  }

  async function selectConversation(conversationId: string) {
    if (streaming) stopStreaming();
    activeConversationId = conversationId;
    loadingMessages = true;
    try {
      const list = await app.loadConversationMessages(conversationId);
      messages = list.map(mapApiMessage);
      await scrollToBottom();
    } catch {
      toast.error('Erro ao carregar mensagens', 'Tente novamente em instantes.');
    } finally {
      loadingMessages = false;
    }
  }

  async function handleNewConversation() {
    if (streaming) stopStreaming();
    try {
      const conv = await app.createConversation('Nova conversa');
      activeConversationId = conv.id;
      messages = [];
    } catch {
      toast.error('Não foi possível criar conversa');
    }
  }

  function stopStreaming() {
    streamAbort?.abort();
    streamAbort = null;
    streaming = false;
    messages = messages.map((m) => (m.streaming ? { ...m, streaming: false } : m));
  }

  async function sendMessage(rawContent?: string) {
    const text = (rawContent ?? inputText).trim();
    if (!text || streaming) return;

    inputText = '';

    // Garante conversa ativa antes de enviar
    let convId = activeConversationId;
    if (!convId) {
      try {
        const title = text.length > 42 ? `${text.slice(0, 42)}...` : text;
        const created = await app.createConversation(title);
        convId = created.id;
        activeConversationId = convId;
      } catch {
        toast.error('Falha ao iniciar conversa com o Copiloto');
        return;
      }
    }

    const userMsg: UiMessage = {
      id: generateUuidV7(),
      role: 'user',
      content: text,
      citations: [],
      toolCalls: [],
      created_at: new Date().toISOString()
    };

    const assistantTempId = generateUuidV7();
    const assistantMsg: UiMessage = {
      id: assistantTempId,
      role: 'assistant',
      content: '',
      citations: [],
      toolCalls: [],
      created_at: new Date().toISOString(),
      streaming: true,
      error: null
    };

    messages = [...messages, userMsg, assistantMsg];
    await scrollToBottom();

    streaming = true;
    streamAbort = new AbortController();

    const updateAssistant = (updater: (msg: UiMessage) => UiMessage) => {
      messages = messages.map((m) => (m.id === assistantTempId ? updater(m) : m));
    };

    const handleSseEvent = (ev: CopilotSseEvent) => {
      if (ev.event === 'tool_call') {
        const tcId = ev.data.id ?? `${ev.data.name}-${Date.now()}`;
        updateAssistant((m) => ({
          ...m,
          toolCalls: [
            ...m.toolCalls,
            { id: tcId, name: ev.data.name, done: false }
          ]
        }));
        void scrollToBottom();
      } else if (ev.event === 'tool_result') {
        updateAssistant((m) => {
          const idx = m.toolCalls.findIndex(
            (tc) => (ev.data.id && tc.id === ev.data.id) || (tc.name === ev.data.name && !tc.done)
          );
          if (idx === -1) {
            return {
              ...m,
              toolCalls: [
                ...m.toolCalls,
                {
                  id: ev.data.id ?? `${ev.data.name}-res`,
                  name: ev.data.name,
                  summary: ev.data.summary,
                  ok: ev.data.ok ?? true,
                  done: true
                }
              ]
            };
          }
          return {
            ...m,
            toolCalls: m.toolCalls.map((tc, i) =>
              i === idx
                ? { ...tc, summary: ev.data.summary, ok: ev.data.ok ?? true, done: true }
                : tc
            )
          };
        });
      } else if (ev.event === 'token') {
        updateAssistant((m) => ({
          ...m,
          content: m.content + ev.data.delta
        }));
        void scrollToBottom();
      } else if (ev.event === 'citations') {
        updateAssistant((m) => ({
          ...m,
          citations: ev.data.citations ?? []
        }));
        void scrollToBottom();
      } else if (ev.event === 'done') {
        updateAssistant((m) => ({
          ...m,
          id: ev.data.message_id || m.id,
          model: ev.data.model ?? m.model,
          streaming: false
        }));
      } else if (ev.event === 'error') {
        updateAssistant((m) => ({
          ...m,
          streaming: false,
          error: ev.data.message || 'Erro durante a resposta do Copiloto.'
        }));
      }
    };

    try {
      await app.sendCopilotMessage(convId, text, handleSseEvent, streamAbort.signal);
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        const msg = err instanceof Error ? err.message : 'Falha na comunicação com o Copiloto.';
        updateAssistant((m) => ({
          ...m,
          streaming: false,
          error: msg
        }));
      }
    } finally {
      streaming = false;
      streamAbort = null;
      messages = messages.map((m) => (m.streaming ? { ...m, streaming: false } : m));
      await scrollToBottom();
    }
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void sendMessage();
    }
  }

  onMount(async () => {
    loadingConversations = true;
    try {
      const list = await app.loadConversations();
      if (list.length > 0 && list[0]) {
        await selectConversation(list[0].id);
      }
    } catch {
      // Sem conversas ou offline
    } finally {
      loadingConversations = false;
    }
  });

  onDestroy(() => {
    streamAbort?.abort();
  });
</script>

<svelte:head>
  <title>Copiloto IA • fin4ncy</title>
</svelte:head>

<div class="flex h-[calc(100dvh-10.5rem)] md:h-[calc(100dvh-4.5rem)] flex-col gap-4">
  <!-- Header -->
  <div class="flex flex-wrap items-center justify-between gap-2">
    <div>
      <div class="flex items-center gap-2">
        <h1 class="text-xl font-bold tracking-tight md:text-2xl">Copiloto Financeiro</h1>
        <Badge variant="ai">
          <Sparkles class="h-3 w-3" />
          SSE Determinístico
        </Badge>
      </div>
      <p class="text-xs text-muted-foreground mt-0.5">
        Pergunte em português sobre gastos, categorias e orçamentos — com citações reais do seu extrato.
      </p>
    </div>

    <Button variant="outline" size="sm" onclick={handleNewConversation} disabled={streaming}>
      <MessageSquarePlus class="h-4 w-4" />
      Nova conversa
    </Button>
  </div>

  <!-- Mobile Conversation Switcher -->
  {#if app.conversations.length > 0}
    <div class="flex items-center gap-1.5 overflow-x-auto pb-1 lg:hidden">
      {#each app.conversations as conv (conv.id)}
        <button
          type="button"
          onclick={() => selectConversation(conv.id)}
          class={cn(
            'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition cursor-pointer',
            activeConversationId === conv.id
              ? 'border-primary bg-primary/12 text-primary'
              : 'border-border bg-card text-muted-foreground hover:text-foreground'
          )}
        >
          <MessagesSquare class="h-3.5 w-3.5" />
          <span class="max-w-[160px] truncate">{conv.title}</span>
        </button>
      {/each}
    </div>
  {/if}

  <!-- Main Workspace -->
  <div class="grid min-h-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-[260px_1fr]">
    <!-- Desktop Conversations Sidebar -->
    <Card class="hidden min-h-0 flex-col p-3 lg:flex">
      <div class="mb-2 flex items-center justify-between px-1">
        <span class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Conversas
        </span>
        <span class="text-[11px] text-muted-foreground">{app.conversations.length}</span>
      </div>

      <div class="flex-1 space-y-1 overflow-y-auto pr-0.5">
        {#if loadingConversations}
          <div class="flex items-center gap-2 px-2 py-4 text-xs text-muted-foreground">
            <Loader2 class="h-3.5 w-3.5 animate-spin" />
            Carregando...
          </div>
        {:else if app.conversations.length === 0}
          <p class="px-2 py-4 text-xs text-muted-foreground">
            Nenhuma conversa ainda. Faça sua primeira pergunta ao lado.
          </p>
        {:else}
          {#each app.conversations as conv (conv.id)}
            <button
              type="button"
              onclick={() => selectConversation(conv.id)}
              class={cn(
                'flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left text-xs font-medium transition cursor-pointer',
                activeConversationId === conv.id
                  ? 'bg-primary/12 text-primary'
                  : 'text-muted-foreground hover:bg-accent hover:text-foreground'
              )}
            >
              <MessagesSquare class="h-4 w-4 shrink-0" />
              <span class="truncate">{conv.title}</span>
            </button>
          {/each}
        {/if}
      </div>
    </Card>

    <!-- Chat Stream Card -->
    <Card class="flex min-h-0 flex-col overflow-hidden">
      {#if activeConversation}
        <div class="flex items-center justify-between border-b border-border/60 px-4 py-2.5 text-xs">
          <div class="flex items-center gap-2 min-w-0">
            <Bot class="h-4 w-4 text-primary shrink-0" />
            <span class="truncate font-semibold">{activeConversation.title}</span>
          </div>
          {#if app.isDemoMode}
            <Badge variant="ai" class="text-[10px]">Modo Demo</Badge>
          {/if}
        </div>
      {/if}

      <!-- Messages List -->
      <div
        bind:this={scrollContainer}
        class="flex-1 space-y-4 overflow-y-auto px-4 py-4"
      >
        {#if loadingMessages}
          <div class="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
            <Loader2 class="h-4 w-4 animate-spin" />
            Carregando histórico...
          </div>
        {:else if messages.length === 0}
          <div class="mx-auto flex max-w-md flex-col items-center justify-center py-8 text-center">
            <div class="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/12 text-primary">
              <Bot class="h-6 w-6" />
            </div>
            <h2 class="mt-3 text-base font-semibold">Como posso ajudar suas finanças hoje?</h2>
            <p class="mt-1 text-xs text-muted-foreground">
              Todas as somas, porcentagens e comparações são calculadas de forma determinística no seu extrato.
            </p>
          </div>
        {:else}
          {#each messages as msg (msg.id)}
            <div class={cn('flex flex-col gap-1.5', msg.role === 'user' ? 'items-end' : 'items-start')}>
              <!-- Tool Call Pills -->
              {#if msg.role === 'assistant' && msg.toolCalls.length > 0}
                <div class="flex flex-wrap gap-1.5">
                  {#each msg.toolCalls as tc (tc.id)}
                    <span
                      class={cn(
                        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium',
                        tc.done
                          ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                          : 'border-indigo-500/25 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300'
                      )}
                    >
                      {#if tc.done}
                        <CheckCircle2 class="h-3 w-3 shrink-0" />
                      {:else}
                        <Loader2 class="h-3 w-3 shrink-0 animate-spin" />
                      {/if}
                      <Wrench class="h-3 w-3 shrink-0 opacity-75" />
                      <span>{getToolLabel(tc.name)}</span>
                    </span>
                  {/each}
                </div>
              {/if}

              <!-- Message Bubble -->
              <div
                class={cn(
                  'max-w-[90%] sm:max-w-[80%] rounded-2xl px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap',
                  msg.role === 'user'
                    ? 'bg-primary text-primary-foreground rounded-br-md'
                    : 'border border-border bg-secondary/45 text-foreground rounded-bl-md'
                )}
              >
                {#if msg.content}
                  {msg.content}
                  {#if msg.streaming}
                    <span class="ml-0.5 inline-block h-4 w-1.5 animate-pulse rounded-xs bg-primary align-middle"></span>
                  {/if}
                {:else if msg.streaming}
                  <span class="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Loader2 class="h-3.5 w-3.5 animate-spin" />
                    Analisando seus dados...
                  </span>
                {/if}

                {#if msg.error}
                  <div class="mt-2 flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                    <AlertCircle class="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{msg.error}</span>
                  </div>
                {/if}
              </div>

              <!-- Citations Chips -->
              {#if msg.role === 'assistant' && msg.citations.length > 0}
                <div class="flex max-w-[92%] flex-wrap gap-1.5 pt-0.5">
                  {#each msg.citations as citation (citation.transaction_id)}
                    <a
                      href="/transactions"
                      class="inline-flex items-center gap-1.5 rounded-xl border border-border bg-background/90 px-2.5 py-1 text-[11px] text-foreground shadow-2xs transition hover:border-primary/40"
                    >
                      <Receipt class="h-3 w-3 text-primary shrink-0" />
                      <span class="max-w-[160px] truncate font-medium">{citation.description}</span>
                      {#if citation.category_name}
                        <span class="hidden text-muted-foreground sm:inline">• {citation.category_name}</span>
                      {/if}
                      <span class="font-semibold tabular-nums text-rose-600 dark:text-rose-400">
                        {formatCents(citation.amount_cents, app.summary.currency)}
                      </span>
                    </a>
                  {/each}
                </div>
              {/if}

              {#if msg.role === 'assistant' && msg.model && !msg.streaming}
                <span class="px-1 text-[10px] text-muted-foreground">
                  {msg.model}
                </span>
              {/if}
            </div>
          {/each}
        {/if}
      </div>

      <!-- Quick Question Chips -->
      <div class="border-t border-border/60 bg-secondary/20 px-4 py-2">
        <div class="flex gap-1.5 overflow-x-auto pb-0.5">
          {#each quickPrompts as prompt (prompt)}
            <button
              type="button"
              disabled={streaming}
              onclick={() => sendMessage(prompt)}
              class="shrink-0 rounded-full border border-border bg-background px-3 py-1 text-xs text-muted-foreground transition hover:border-primary/40 hover:text-foreground disabled:opacity-50 cursor-pointer"
            >
              {prompt}
            </button>
          {/each}
        </div>
      </div>

      <!-- Composer -->
      <form
        onsubmit={(e) => {
          e.preventDefault();
          void sendMessage();
        }}
        class="flex items-end gap-2 border-t border-border/60 p-3"
      >
        <textarea
          rows="1"
          bind:value={inputText}
          onkeydown={handleKeydown}
          placeholder="Pergunte sobre seus gastos, orçamentos ou tendências..."
          disabled={streaming}
          class="min-h-11 max-h-28 flex-1 resize-none rounded-xl border border-input bg-background px-3.5 py-2.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
        ></textarea>

        {#if streaming}
          <Button
            type="button"
            variant="destructive"
            size="icon"
            onclick={stopStreaming}
            aria-label="Parar resposta"
          >
            <Square class="h-4 w-4 fill-current" />
          </Button>
        {:else}
          <Button
            type="submit"
            size="icon"
            disabled={!inputText.trim()}
            aria-label="Enviar mensagem"
          >
            <Send class="h-4 w-4" />
          </Button>
        {/if}
      </form>
    </Card>
  </div>
</div>
