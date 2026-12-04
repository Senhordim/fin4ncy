<script lang="ts">
  import { DEFAULT_CURRENCY, formatCents } from '@fin4ncy/shared';
  import { AlertTriangle, Plus, Target } from 'lucide-svelte';
  import { app } from '$lib/stores/app.svelte';
  import { formatMonthLabel, parseDigitsToCents } from '$lib/utils';
  import Card from '$lib/components/ui/Card.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Badge from '$lib/components/ui/Badge.svelte';
  import Progress from '$lib/components/ui/Progress.svelte';
  import DrawerModal from '$lib/components/ui/DrawerModal.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  import Label from '$lib/components/ui/Label.svelte';
  import MoneyDisplay from '$lib/components/MoneyDisplay.svelte';
  import CategoryIcon from '$lib/components/CategoryIcon.svelte';

  let modalOpen = $state(false);
  let name = $state('');
  let categoryId = $state<string>('');
  let rawLimitDigits = $state('');
  let submitting = $state(false);

  const limitCents = $derived(parseDigitsToCents(rawLimitDigits));
  const globalBudget = $derived(app.budgets.find((b) => b.category_id === null) ?? null);
  const categoryBudgets = $derived(app.budgets.filter((b) => b.category_id !== null));
  const expenseCategories = $derived(
    app.categories.filter((c) => c.kind === 'expense' && c.level === 1)
  );

  async function handleCreateBudget(e: SubmitEvent) {
    e.preventDefault();
    if (!name.trim() || limitCents <= 0) return;
    submitting = true;
    try {
      await app.createBudget({
        name: name.trim(),
        category_id: categoryId || null,
        limit_cents: limitCents
      });
      name = '';
      categoryId = '';
      rawLimitDigits = '';
      modalOpen = false;
    } finally {
      submitting = false;
    }
  }
</script>

<div class="space-y-5">
  <div class="flex items-center justify-between gap-2">
    <div>
      <p class="text-xs font-medium uppercase tracking-wider text-muted-foreground capitalize">
        {formatMonthLabel(app.selectedMonth)}
      </p>
      <h1 class="text-xl font-bold tracking-tight md:text-2xl">Orçamentos</h1>
    </div>
    <Button size="sm" onclick={() => (modalOpen = true)}>
      <Plus class="h-4 w-4" />
      Novo orçamento
    </Button>
  </div>

  <!-- Orçamento Mensal Global -->
  {#if globalBudget}
    <Card class="p-5 space-y-3 border-primary/25 bg-primary/5">
      <div class="flex items-start justify-between gap-2">
        <div class="flex items-center gap-2.5">
          <span class="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/15 text-primary">
            <Target class="h-5 w-5" />
          </span>
          <div>
            <p class="text-sm font-semibold">{globalBudget.name}</p>
            <p class="text-xs text-muted-foreground">Teto consolidado de despesas no mês</p>
          </div>
        </div>
        {#if globalBudget.percentage_used > 100}
          <Badge variant="destructive">
            <AlertTriangle class="h-3 w-3" />
            Estourado ({globalBudget.percentage_used}%)
          </Badge>
        {:else if globalBudget.percentage_used >= 80}
          <Badge variant="review">{globalBudget.percentage_used}% usado</Badge>
        {:else}
          <Badge variant="income">{globalBudget.percentage_used}% usado</Badge>
        {/if}
      </div>

      <Progress value={globalBudget.spent_cents} max={globalBudget.limit_cents} class="h-3" />

      <div class="flex items-center justify-between text-xs text-muted-foreground">
        <span>
          Gasto: <MoneyDisplay cents={globalBudget.spent_cents} class="text-xs text-foreground" />
        </span>
        <span>
          Limite: <MoneyDisplay cents={globalBudget.limit_cents} class="text-xs text-foreground" />
        </span>
      </div>
    </Card>
  {/if}

  <!-- Orçamentos por Categoria -->
  <div class="grid grid-cols-1 gap-3.5 md:grid-cols-2">
    {#each categoryBudgets as budget (budget.id)}
      {@const visual = app.getCategoryVisual(budget.category_id)}
      <Card class="p-4 space-y-3">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2.5 min-w-0">
            <CategoryIcon icon={visual.icon} color={visual.color} size="sm" />
            <div class="min-w-0">
              <p class="truncate text-sm font-semibold">{budget.name}</p>
              <p class="text-[11px] text-muted-foreground">
                {#if budget.remaining_cents >= 0}
                  Disponível: <MoneyDisplay cents={budget.remaining_cents} class="text-[11px] font-medium" />
                {:else}
                  Acima em <MoneyDisplay cents={Math.abs(budget.remaining_cents)} kind="expense" class="text-[11px]" />
                {/if}
              </p>
            </div>
          </div>

          <Badge
            variant={budget.percentage_used > 100
              ? 'destructive'
              : budget.percentage_used >= 80
                ? 'review'
                : 'secondary'}
          >
            {budget.percentage_used}%
          </Badge>
        </div>

        <Progress value={budget.spent_cents} max={budget.limit_cents} />

        <div class="flex items-center justify-between text-xs text-muted-foreground">
          <MoneyDisplay cents={budget.spent_cents} class="text-xs text-foreground" />
          <span>de <MoneyDisplay cents={budget.limit_cents} class="text-xs font-normal" /></span>
        </div>
      </Card>
    {:else}
      <Card class="p-8 text-center md:col-span-2">
        <p class="text-sm font-medium">Nenhum orçamento por categoria</p>
        <p class="mt-1 text-xs text-muted-foreground">
          Defina limites mensais por categoria para receber alertas antecipados.
        </p>
      </Card>
    {/each}
  </div>
</div>

<DrawerModal
  bind:open={modalOpen}
  title="Novo orçamento mensal"
  description="Crie um orçamento global ou vinculado a uma categoria de despesa."
>
  <form onsubmit={handleCreateBudget} class="space-y-4">
    <div class="space-y-1.5">
      <Label for="bud-cat">Categoria</Label>
      <select
        id="bud-cat"
        bind:value={categoryId}
        onchange={() => {
          if (!name && categoryId) {
            name = app.getCategoryLabel(categoryId);
          }
        }}
        class="flex min-h-11 w-full rounded-xl border border-input bg-background px-3 text-sm"
      >
        <option value="">Global (todas as despesas)</option>
        {#each expenseCategories as cat (cat.id)}
          <option value={cat.id}>{cat.name}</option>
        {/each}
      </select>
    </div>

    <div class="space-y-1.5">
      <Label for="bud-name">Nome do orçamento</Label>
      <Input id="bud-name" bind:value={name} placeholder="Ex.: Alimentação" required />
    </div>

    <div class="space-y-1.5">
      <Label for="bud-limit">Limite mensal ({DEFAULT_CURRENCY})</Label>
      <Input
        id="bud-limit"
        inputmode="numeric"
        placeholder="R$ 0,00"
        value={limitCents > 0 ? formatCents(limitCents, DEFAULT_CURRENCY) : ''}
        oninput={(e) => {
          rawLimitDigits = (e.currentTarget as HTMLInputElement).value.replace(/\D/g, '');
        }}
        required
      />
    </div>

    <Button type="submit" size="lg" class="w-full" disabled={submitting || limitCents <= 0}>
      {submitting ? 'Salvando...' : 'Criar orçamento'}
    </Button>
  </form>
</DrawerModal>
