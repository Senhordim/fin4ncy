<script lang="ts">
  import { untrack } from 'svelte';
  import { get } from 'svelte/store';
  import { page } from '$app/state';
  import { createVirtualizer } from '@tanstack/svelte-virtual';
  import { Loader2, Search, Sparkles, Trash2, X } from 'lucide-svelte';
  import type { Transaction } from '$lib/api/types';
  import { app } from '$lib/stores/app.svelte';
  import { cn, groupTransactionsByDay } from '$lib/utils';
  import Card from '$lib/components/ui/Card.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Badge from '$lib/components/ui/Badge.svelte';
  import MoneyDisplay from '$lib/components/MoneyDisplay.svelte';
  import CategoryIcon from '$lib/components/CategoryIcon.svelte';
  import AiSourceBadge from '$lib/components/AiSourceBadge.svelte';

  type FilterTab = 'all' | 'expense' | 'income' | 'review';

  let search = $state('');
  let activeFilter = $state<FilterTab>(
    page.url.searchParams.get('filter') === 'review' ? 'review' : 'all'
  );
  let lastQuerySignature = '';

  function buildServerFilters(qText: string, filter: FilterTab) {
    const trimmed = qText.trim();
    return {
      ...(trimmed ? { q: trimmed } : {}),
      ...(filter === 'expense' || filter === 'income' ? { type: filter } : {}),
      ...(filter === 'review' ? { needs_review: true } : {})
    };
  }

  $effect(() => {
    const qText = search;
    const filter = activeFilter;
    const demo = app.isDemoMode;
    const authed = app.isAuthenticated;

    if (demo || !authed) return;

    const filters = buildServerFilters(qText, filter);
    const sig = JSON.stringify(filters);
    if (sig === lastQuerySignature) return;

    const delay = qText.trim() ? 300 : 0;
    const timer = setTimeout(() => {
      lastQuerySignature = sig;
      void app.fetchTransactions(filters);
    }, delay);

    return () => clearTimeout(timer);
  });

  function measureRow(node: HTMLDivElement) {
    get(virtualizer).measureElement(node);
    return {
      update() {
        get(virtualizer).measureElement(node);
      }
    };
  }

  const filteredTransactions = $derived.by(() => {
    if (!app.isDemoMode) return app.transactions;
    const q = search.trim().toLowerCase();
    return app.transactions.filter((tx) => {
      if (activeFilter === 'expense' && tx.type !== 'expense') return false;
      if (activeFilter === 'income' && tx.type !== 'income') return false;
      if (activeFilter === 'review' && !tx.needs_review && tx.categorization_source !== 'uncategorized') {
        return false;
      }
      if (!q) return true;
      const catLabel = app.getCategoryLabel(tx.category_id).toLowerCase();
      return (
        tx.description.toLowerCase().includes(q) ||
        (tx.merchant_name?.toLowerCase().includes(q) ?? false) ||
        catLabel.includes(q)
      );
    });
  });

  const grouped = $derived(groupTransactionsByDay(filteredTransactions));

  type VirtualRow =
    | { kind: 'header'; key: string; label: string }
    | { kind: 'tx'; key: string; tx: Transaction; isFirst: boolean; isLast: boolean };

  const virtualRows = $derived.by<VirtualRow[]>(() => {
    const rows: VirtualRow[] = [];
    for (const group of grouped) {
      rows.push({ kind: 'header', key: `h-${group.dateKey}`, label: group.label });
      group.items.forEach((tx, idx) => {
        rows.push({
          kind: 'tx',
          key: tx.id,
          tx,
          isFirst: idx === 0,
          isLast: idx === group.items.length - 1
        });
      });
    }
    return rows;
  });

  let scrollContainerEl = $state<HTMLDivElement | null>(null);

  const virtualizer = createVirtualizer<HTMLDivElement, HTMLDivElement>({
    count: 0,
    getScrollElement: () => scrollContainerEl,
    estimateSize: () => 84,
    overscan: 8
  });

  $effect(() => {
    const rows = virtualRows;
    const scrollEl = scrollContainerEl;
    untrack(() => {
      get(virtualizer).setOptions({
        count: rows.length,
        getScrollElement: () => scrollEl,
        estimateSize: (index) => (rows[index]?.kind === 'header' ? 36 : 84),
        getItemKey: (index) => rows[index]?.key ?? index,
        overscan: 8
      });
    });
  });

  const tabs: Array<{ id: FilterTab; label: string }> = [
    { id: 'all', label: 'Todos' },
    { id: 'expense', label: 'Despesas' },
    { id: 'income', label: 'Receitas' },
    { id: 'review', label: 'Revisar IA' }
  ];
</script>

<div class="space-y-4">
  <div class="flex items-center justify-between">
    <div>
      <h1 class="text-xl font-bold tracking-tight md:text-2xl">Extrato</h1>
      <p class="text-xs text-muted-foreground">
        Toque na categoria ou badge para recategorizar em 1 toque.
      </p>
    </div>
    <Button size="sm" onclick={() => (app.quickAddOpen = true)}>+ Novo</Button>
  </div>

  <!-- Banner 1-toque de Suggested Rule retornado pela API / IA -->
  {#if app.suggestedRuleBanner}
    <Card class="border-indigo-500/30 bg-indigo-500/8 p-3.5">
      <div class="flex items-start gap-3">
        <div class="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-500/15 text-indigo-600 dark:text-indigo-300">
          <Sparkles class="h-4.5 w-4.5" />
        </div>
        <div class="min-w-0 flex-1 space-y-2">
          <p class="text-sm font-semibold leading-snug">
            Criar regra automática?
          </p>
          <p class="text-xs text-muted-foreground">
            Sempre categorizar lançamentos contendo
            <strong class="text-foreground">"{app.suggestedRuleBanner.match_value}"</strong>
            em <strong class="text-foreground">{app.getCategoryLabel(app.suggestedRuleBanner.category_id)}</strong>.
          </p>
          <div class="flex flex-wrap gap-2">
            <Button size="sm" onclick={() => void app.acceptSuggestedRule()}>
              Criar regra em 1 toque
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onclick={() => (app.suggestedRuleBanner = null)}
            >
              Agora não
            </Button>
          </div>
        </div>
        <button
          type="button"
          aria-label="Fechar sugestão"
          onclick={() => (app.suggestedRuleBanner = null)}
          class="inline-flex h-8 w-8 items-center justify-center rounded-full text-muted-foreground hover:bg-accent cursor-pointer"
        >
          <X class="h-4 w-4" />
        </button>
      </div>
    </Card>
  {/if}

  <!-- Busca + Filtros Rápidos -->
  <div class="space-y-3">
    <div class="relative">
      <Search class="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        bind:value={search}
        placeholder="Buscar por estabelecimento, descrição ou categoria..."
        class="pl-10"
      />
    </div>

    <div class="flex gap-2 overflow-x-auto pb-1">
      {#each tabs as tab (tab.id)}
        <button
          type="button"
          onclick={() => (activeFilter = tab.id)}
          class={cn(
            'inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-xs font-semibold transition-colors cursor-pointer',
            activeFilter === tab.id
              ? 'border-primary bg-primary text-primary-foreground'
              : 'border-border bg-card text-muted-foreground hover:bg-accent hover:text-foreground'
          )}
        >
          <span>{tab.label}</span>
          {#if tab.id === 'review' && app.summary.needs_review_count > 0}
            <Badge
              variant={activeFilter === 'review' ? 'secondary' : 'review'}
              class="px-1.5 py-0 text-[10px]"
            >
              {app.summary.needs_review_count}
            </Badge>
          {/if}
        </button>
      {/each}
    </div>
  </div>

  <!-- Lista Virtualizada Agrupada por Dia -->
  {#if virtualRows.length === 0}
    <Card class="p-8 text-center space-y-2">
      <p class="text-sm font-medium">Nenhuma transação encontrada</p>
      <p class="text-xs text-muted-foreground">
        Ajuste os filtros ou toque no botão + para registrar um lançamento.
      </p>
    </Card>
  {:else}
    <div
      bind:this={scrollContainerEl}
      class="max-h-[70vh] overflow-y-auto pr-1"
      aria-label="Lista de transações"
    >
      <div
        class="relative w-full"
        style="height: {$virtualizer.getTotalSize()}px;"
      >
        {#each $virtualizer.getVirtualItems() as vItem (vItem.key)}
          {@const row = virtualRows[vItem.index]}
          {#if row}
            <div
              data-index={vItem.index}
              use:measureRow
              class="absolute top-0 left-0 w-full"
              style="transform: translateY({vItem.start}px);"
            >
              {#if row.kind === 'header'}
                <h2 class="px-1 pt-2 pb-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  {row.label}
                </h2>
              {:else}
                {@const tx = row.tx}
                {@const visual = app.getCategoryVisual(tx.category_id)}
                {@const account = app.accountMap.get(tx.account_id)}
                <div
                  class={cn(
                    'flex items-center gap-3 border-x border-border bg-card p-3.5 transition-colors hover:bg-accent/40',
                    row.isFirst && 'rounded-t-2xl border-t',
                    row.isLast ? 'rounded-b-2xl border-b mb-2' : 'border-b border-border/60'
                  )}
                >
                  <button
                    type="button"
                    onclick={() => (app.recategorizeTxId = tx.id)}
                    aria-label={`Recategorizar ${tx.description}`}
                    class="shrink-0 cursor-pointer transition-transform active:scale-95"
                  >
                    <CategoryIcon icon={visual.icon} color={visual.color} />
                  </button>

                  <div class="min-w-0 flex-1">
                    <div class="flex items-center gap-2">
                      <p class="truncate text-sm font-semibold">{tx.description}</p>
                    </div>

                    <div class="mt-1 flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onclick={() => (app.recategorizeTxId = tx.id)}
                        class="inline-flex min-h-7 items-center rounded-lg bg-secondary/80 px-2 py-0.5 text-xs font-medium text-foreground hover:bg-primary/15 hover:text-primary cursor-pointer"
                      >
                        {app.getCategoryLabel(tx.category_id)}
                      </button>

                      <button
                        type="button"
                        onclick={() => (app.recategorizeTxId = tx.id)}
                        class="cursor-pointer"
                      >
                        <AiSourceBadge
                          source={tx.categorization_source}
                          confidence={tx.confidence_score}
                          needsReview={tx.needs_review}
                        />
                      </button>

                      {#if account}
                        <span class="text-[11px] text-muted-foreground">• {account.name}</span>
                      {/if}
                    </div>
                  </div>

                  <div class="flex shrink-0 flex-col items-end gap-1">
                    <MoneyDisplay
                      cents={tx.amount_cents}
                      currency={tx.currency}
                      kind={tx.type}
                      class="text-sm"
                    />
                    <button
                      type="button"
                      onclick={() => void app.deleteTransaction(tx.id)}
                      aria-label={`Excluir ${tx.description}`}
                      class="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-destructive/15 hover:text-destructive cursor-pointer"
                    >
                      <Trash2 class="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              {/if}
            </div>
          {/if}
        {/each}
      </div>
    </div>

    {#if app.transactionsNextCursor}
      <div class="flex justify-center pt-2">
        <Button
          variant="outline"
          disabled={app.loadingMoreTransactions}
          onclick={() => void app.loadMoreTransactions()}
        >
          {#if app.loadingMoreTransactions}
            <Loader2 class="h-4 w-4 animate-spin" />
            Carregando...
          {:else}
            Carregar mais
          {/if}
        </Button>
      </div>
    {/if}
  {/if}
</div>
