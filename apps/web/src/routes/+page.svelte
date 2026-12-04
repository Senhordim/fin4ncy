<script lang="ts">
  import {
    AlertTriangle,
    ArrowDownRight,
    ArrowUpRight,
    ChevronLeft,
    ChevronRight,
    Eye,
    EyeOff,
    Wallet
  } from 'lucide-svelte';
  import { app } from '$lib/stores/app.svelte';
  import { formatMonthLabel } from '$lib/utils';
  import Card from '$lib/components/ui/Card.svelte';
  import Badge from '$lib/components/ui/Badge.svelte';
  import Progress from '$lib/components/ui/Progress.svelte';
  import MoneyDisplay from '$lib/components/MoneyDisplay.svelte';
  import CategoryIcon from '$lib/components/CategoryIcon.svelte';
  import AiSourceBadge from '$lib/components/AiSourceBadge.svelte';

  const recentTransactions = $derived(app.transactions.slice(0, 5));
  const topBudgets = $derived(app.budgets.slice(0, 3));
</script>

<div class="space-y-5">
  <!-- Saudação & Seletor de Mês -->
  <div class="flex flex-wrap items-center justify-between gap-2">
    <div>
      <div class="flex items-center gap-1.5">
        <button
          type="button"
          onclick={() => void app.shiftSelectedMonth(-1)}
          aria-label="Mês anterior"
          class="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground transition hover:bg-accent hover:text-foreground cursor-pointer"
        >
          <ChevronLeft class="h-4 w-4" />
        </button>
        <p class="min-w-[130px] text-center text-xs font-semibold uppercase tracking-wider text-muted-foreground capitalize">
          {formatMonthLabel(app.selectedMonth)}
        </p>
        <button
          type="button"
          onclick={() => void app.shiftSelectedMonth(1)}
          aria-label="Próximo mês"
          class="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground transition hover:bg-accent hover:text-foreground cursor-pointer"
        >
          <ChevronRight class="h-4 w-4" />
        </button>
      </div>
      <h1 class="mt-1 text-xl font-bold tracking-tight md:text-2xl">
        Olá, {app.user?.name?.split(' ')[0] ?? 'fin4ncy'}
      </h1>
    </div>

    {#if app.summary.needs_review_count > 0}
      <a href="/transactions?filter=review">
        <Badge variant="review" class="min-h-9 px-3 py-1">
          <AlertTriangle class="h-3.5 w-3.5" />
          {app.summary.needs_review_count} para revisar
        </Badge>
      </a>
    {/if}
  </div>

  <!-- Card Principal: Saldo Consolidado + Receitas vs Despesas -->
  <Card class="overflow-hidden border-0 bg-gradient-to-br from-indigo-600 via-indigo-600 to-violet-700 p-5 text-white shadow-md">
    <div class="flex items-start justify-between">
      <div>
        <p class="text-xs font-medium text-indigo-100">Saldo consolidado</p>
        <div class="mt-1 text-3xl font-bold tracking-tight">
          <MoneyDisplay
            cents={app.summary.total_balance_cents}
            currency={app.summary.currency}
            class="text-white"
          />
        </div>
      </div>

      <button
        type="button"
        onclick={() => (app.hideValues = !app.hideValues)}
        aria-label={app.hideValues ? 'Mostrar valores' : 'Ocultar valores'}
        class="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-white/15 text-white hover:bg-white/25 cursor-pointer"
      >
        {#if app.hideValues}
          <EyeOff class="h-5 w-5" />
        {:else}
          <Eye class="h-5 w-5" />
        {/if}
      </button>
    </div>

    <div class="mt-5 grid grid-cols-2 gap-3">
      <div class="rounded-2xl bg-white/12 p-3 backdrop-blur-xs">
        <div class="flex items-center gap-1.5 text-xs text-emerald-200">
          <ArrowUpRight class="h-4 w-4" />
          Receitas do mês
        </div>
        <div class="mt-1 text-base font-bold">
          <MoneyDisplay
            cents={app.summary.income_cents}
            currency={app.summary.currency}
            class="text-white"
          />
        </div>
      </div>

      <div class="rounded-2xl bg-white/12 p-3 backdrop-blur-xs">
        <div class="flex items-center gap-1.5 text-xs text-rose-200">
          <ArrowDownRight class="h-4 w-4" />
          Despesas do mês
        </div>
        <div class="mt-1 text-base font-bold">
          <MoneyDisplay
            cents={app.summary.expense_cents}
            currency={app.summary.currency}
            class="text-white"
          />
        </div>
      </div>
    </div>
  </Card>

  <!-- Strip Horizontal de Contas -->
  {#if app.accounts.length > 0}
    <section aria-label="Contas">
      <div class="flex gap-3 overflow-x-auto pb-1">
        {#each app.accounts as account (account.id)}
          <Card class="min-w-[170px] shrink-0 p-3.5">
            <div class="flex items-center gap-2 text-xs text-muted-foreground">
              <Wallet class="h-3.5 w-3.5" style="color: {account.color ?? '#6366F1'}" />
              <span class="truncate font-medium">{account.name}</span>
            </div>
            <div class="mt-1.5 text-base">
              <MoneyDisplay
                cents={account.cached_balance_cents}
                currency={account.currency}
                kind={account.cached_balance_cents < 0 ? 'expense' : 'neutral'}
              />
            </div>
          </Card>
        {/each}
      </div>
    </section>
  {/if}

  <!-- Grid Responsivo: Top Categorias + Orçamentos -->
  <div class="grid grid-cols-1 gap-4 lg:grid-cols-2">
    <!-- Top Categorias -->
    <Card class="p-4 space-y-3.5">
      <div class="flex items-center justify-between">
        <h2 class="text-sm font-semibold">Gastos por categoria</h2>
        <a
          href="/categories"
          class="inline-flex items-center gap-0.5 text-xs font-medium text-primary hover:underline"
        >
          Ver todas <ChevronRight class="h-3.5 w-3.5" />
        </a>
      </div>

      {#if app.topExpenseCategories.length === 0}
        <p class="py-6 text-center text-xs text-muted-foreground">
          Nenhuma despesa registrada ainda.
        </p>
      {:else}
        <div class="space-y-3">
          {#each app.topExpenseCategories as item (item.category_id ?? item.category_name)}
            <div class="space-y-1.5">
              <div class="flex items-center justify-between gap-2 text-sm">
                <div class="flex items-center gap-2 min-w-0">
                  <CategoryIcon icon={item.icon} color={item.color} size="sm" />
                  <span class="truncate font-medium">{item.category_name}</span>
                  <span class="text-xs text-muted-foreground">({item.percentage}%)</span>
                </div>
                <MoneyDisplay cents={item.total_cents} class="text-sm" />
              </div>
              <Progress value={item.percentage} max={100} color={item.color} class="h-2" />
            </div>
          {/each}
        </div>
      {/if}
    </Card>

    <!-- Resumo de Orçamentos -->
    <Card class="p-4 space-y-3.5">
      <div class="flex items-center justify-between">
        <h2 class="text-sm font-semibold">Orçamentos do mês</h2>
        <a
          href="/budgets"
          class="inline-flex items-center gap-0.5 text-xs font-medium text-primary hover:underline"
        >
          Gerenciar <ChevronRight class="h-3.5 w-3.5" />
        </a>
      </div>

      {#if topBudgets.length === 0}
        <p class="py-6 text-center text-xs text-muted-foreground">
          Crie um orçamento para acompanhar seus limites mensais.
        </p>
      {:else}
        <div class="space-y-3.5">
          {#each topBudgets as budget (budget.id)}
            <div class="space-y-1.5">
              <div class="flex items-center justify-between gap-2 text-sm">
                <span class="truncate font-medium">{budget.name}</span>
                <span class="text-xs tabular-nums text-muted-foreground">
                  <MoneyDisplay cents={budget.spent_cents} class="text-xs font-semibold text-foreground" />
                  /
                  <MoneyDisplay cents={budget.limit_cents} class="text-xs font-normal" />
                </span>
              </div>
              <Progress value={budget.spent_cents} max={budget.limit_cents} />
              <div class="flex justify-between text-[11px] text-muted-foreground">
                <span>{budget.percentage_used}% utilizado</span>
                <span>
                  {#if budget.remaining_cents >= 0}
                    Restam <MoneyDisplay cents={budget.remaining_cents} class="text-[11px]" />
                  {:else}
                    Excedido em <MoneyDisplay cents={Math.abs(budget.remaining_cents)} kind="expense" class="text-[11px]" />
                  {/if}
                </span>
              </div>
            </div>
          {/each}
        </div>
      {/if}
    </Card>
  </div>

  <!-- Últimas Transações -->
  <Card class="p-4 space-y-3">
    <div class="flex items-center justify-between">
      <h2 class="text-sm font-semibold">Últimos lançamentos</h2>
      <a
        href="/transactions"
        class="inline-flex items-center gap-0.5 text-xs font-medium text-primary hover:underline"
      >
        Ver extrato <ChevronRight class="h-3.5 w-3.5" />
      </a>
    </div>

    <div class="divide-y divide-border/60">
      {#each recentTransactions as tx (tx.id)}
        {@const visual = app.getCategoryVisual(tx.category_id)}
        <div class="flex items-center gap-3 py-3 first:pt-1 last:pb-1">
          <button
            type="button"
            onclick={() => (app.recategorizeTxId = tx.id)}
            aria-label={`Recategorizar ${tx.description}`}
            class="shrink-0 cursor-pointer transition-transform active:scale-95"
          >
            <CategoryIcon icon={visual.icon} color={visual.color} />
          </button>

          <div class="min-w-0 flex-1">
            <p class="truncate text-sm font-medium">{tx.description}</p>
            <div class="mt-0.5 flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onclick={() => (app.recategorizeTxId = tx.id)}
                class="text-xs text-muted-foreground hover:text-primary hover:underline cursor-pointer"
              >
                {app.getCategoryLabel(tx.category_id)}
              </button>
              <AiSourceBadge
                source={tx.categorization_source}
                confidence={tx.confidence_score}
                needsReview={tx.needs_review}
              />
            </div>
          </div>

          <MoneyDisplay
            cents={tx.amount_cents}
            currency={tx.currency}
            kind={tx.type}
            class="text-sm shrink-0"
          />
        </div>
      {:else}
        <p class="py-8 text-center text-xs text-muted-foreground">
          Nenhum lançamento encontrado. Toque no botão + para adicionar.
        </p>
      {/each}
    </div>
  </Card>
</div>
