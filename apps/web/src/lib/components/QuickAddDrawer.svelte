<script lang="ts">
  import { DEFAULT_CURRENCY, formatCents, type TransactionType } from '@fin4ncy/shared';
  import { Sparkles, ArrowLeftRight, TrendingDown, TrendingUp } from 'lucide-svelte';
  import { app } from '$lib/stores/app.svelte';
  import { cn, parseDigitsToCents } from '$lib/utils';
  import DrawerModal from './ui/DrawerModal.svelte';
  import Button from './ui/Button.svelte';
  import Input from './ui/Input.svelte';
  import Label from './ui/Label.svelte';
  import Badge from './ui/Badge.svelte';

  let type = $state<TransactionType>('expense');
  let rawDigits = $state('');
  let description = $state('');
  let accountId = $state('');
  let destinationAccountId = $state('');
  let selectedCategoryId = $state<string>('');
  let dateValue = $state(new Date().toISOString().slice(0, 10));
  let submitting = $state(false);

  const amountCents = $derived(parseDigitsToCents(rawDigits));
  const formattedPreview = $derived(formatCents(amountCents, DEFAULT_CURRENCY));

  const autoSuggestion = $derived(
    type !== 'transfer' && !selectedCategoryId ? app.suggestCategoryLocally(description) : null
  );

  const availableCategories = $derived(
    app.categories.filter((c) => (type === 'income' ? c.kind === 'income' : c.kind === 'expense'))
  );

  $effect(() => {
    if (app.quickAddOpen && !accountId && app.accounts.length > 0) {
      accountId = app.accounts[0]!.id;
      if (app.accounts.length > 1) {
        destinationAccountId = app.accounts[1]!.id;
      }
    }
  });

  function resetForm() {
    rawDigits = '';
    description = '';
    selectedCategoryId = '';
    dateValue = new Date().toISOString().slice(0, 10);
    type = 'expense';
  }

  async function handleSubmit(e: SubmitEvent) {
    e.preventDefault();
    if (amountCents <= 0 || !description.trim() || !accountId) return;

    submitting = true;
    try {
      await app.createTransaction({
        account_id: accountId,
        destination_account_id: type === 'transfer' ? destinationAccountId : null,
        category_id: type === 'transfer' ? null : selectedCategoryId || null,
        type,
        amount_cents: amountCents,
        currency: DEFAULT_CURRENCY,
        description: description.trim(),
        occurred_at: new Date(`${dateValue}T12:00:00`).toISOString()
      });
      resetForm();
      app.quickAddOpen = false;
    } finally {
      submitting = false;
    }
  }
</script>

<DrawerModal
  bind:open={app.quickAddOpen}
  title="Novo lançamento"
  description="Digite o valor e a descrição — a IA sugere a categoria automaticamente."
>
  <form onsubmit={handleSubmit} class="space-y-4">
    <!-- Tipo de Transação -->
    <div class="grid grid-cols-3 gap-1.5 rounded-2xl bg-secondary p-1">
      <button
        type="button"
        onclick={() => {
          type = 'expense';
          selectedCategoryId = '';
        }}
        class={cn(
          'flex min-h-10 items-center justify-center gap-1.5 rounded-xl text-xs font-semibold transition-all cursor-pointer',
          type === 'expense'
            ? 'bg-card text-rose-600 dark:text-rose-400 shadow-xs'
            : 'text-muted-foreground'
        )}
      >
        <TrendingDown class="h-4 w-4" />
        Despesa
      </button>
      <button
        type="button"
        onclick={() => {
          type = 'income';
          selectedCategoryId = '';
        }}
        class={cn(
          'flex min-h-10 items-center justify-center gap-1.5 rounded-xl text-xs font-semibold transition-all cursor-pointer',
          type === 'income'
            ? 'bg-card text-emerald-600 dark:text-emerald-400 shadow-xs'
            : 'text-muted-foreground'
        )}
      >
        <TrendingUp class="h-4 w-4" />
        Receita
      </button>
      <button
        type="button"
        onclick={() => {
          type = 'transfer';
          selectedCategoryId = '';
        }}
        class={cn(
          'flex min-h-10 items-center justify-center gap-1.5 rounded-xl text-xs font-semibold transition-all cursor-pointer',
          type === 'transfer'
            ? 'bg-card text-sky-600 dark:text-sky-400 shadow-xs'
            : 'text-muted-foreground'
        )}
      >
        <ArrowLeftRight class="h-4 w-4" />
        Transferência
      </button>
    </div>

    <!-- Valor em centavos inteiros -->
    <div class="rounded-2xl border border-border bg-secondary/40 p-4 text-center">
      <Label for="quick-amount" class="block mb-1">Valor ({DEFAULT_CURRENCY})</Label>
      <input
        id="quick-amount"
        type="text"
        inputmode="numeric"
        autocomplete="off"
        placeholder="R$ 0,00"
        value={amountCents > 0 ? formattedPreview : ''}
        oninput={(e) => {
          rawDigits = (e.currentTarget as HTMLInputElement).value.replace(/\D/g, '');
        }}
        class="w-full bg-transparent text-center text-3xl font-bold tabular-nums tracking-tight outline-none placeholder:text-muted-foreground/50"
        required
      />
    </div>

    <!-- Descrição -->
    <div class="space-y-1.5">
      <Label for="quick-desc">Descrição / Estabelecimento</Label>
      <Input
        id="quick-desc"
        bind:value={description}
        placeholder="Ex.: Drogasil, iFood, Uber Aeroporto..."
        required
      />
      {#if autoSuggestion}
        <div class="flex items-center gap-2 pt-1">
          <Badge variant="ai">
            <Sparkles class="h-3 w-3" />
            Sugestão: {app.getCategoryLabel(autoSuggestion.categoryId)}
            ({Math.round(autoSuggestion.confidence * 100)}%)
          </Badge>
        </div>
      {/if}
    </div>

    <!-- Conta & Data -->
    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <div class="space-y-1.5">
        <Label for="quick-account">{type === 'transfer' ? 'Conta de origem' : 'Conta / Cartão'}</Label>
        <select
          id="quick-account"
          bind:value={accountId}
          class="flex min-h-11 w-full rounded-xl border border-input bg-background px-3 text-sm"
          required
        >
          {#each app.accounts as acc (acc.id)}
            <option value={acc.id}>{acc.name}</option>
          {/each}
        </select>
      </div>

      {#if type === 'transfer'}
        <div class="space-y-1.5">
          <Label for="quick-dest-account">Conta de destino</Label>
          <select
            id="quick-dest-account"
            bind:value={destinationAccountId}
            class="flex min-h-11 w-full rounded-xl border border-input bg-background px-3 text-sm"
            required
          >
            {#each app.accounts.filter((a) => a.id !== accountId) as acc (acc.id)}
              <option value={acc.id}>{acc.name}</option>
            {/each}
          </select>
        </div>
      {:else}
        <div class="space-y-1.5">
          <Label for="quick-date">Data</Label>
          <Input id="quick-date" type="date" bind:value={dateValue} required />
        </div>
      {/if}
    </div>

    {#if type !== 'transfer'}
      <div class="space-y-1.5">
        <Label for="quick-category">Categoria (opcional — deixe em branco para IA)</Label>
        <select
          id="quick-category"
          bind:value={selectedCategoryId}
          class="flex min-h-11 w-full rounded-xl border border-input bg-background px-3 text-sm"
        >
          <option value="">✨ Auto-categorizar com IA / Regras</option>
          {#each availableCategories as cat (cat.id)}
            <option value={cat.id}>
              {cat.level === 2 ? `↳ ${app.getCategoryLabel(cat.id)}` : cat.name}
            </option>
          {/each}
        </select>
      </div>
    {/if}

    <Button
      type="submit"
      size="lg"
      class="w-full"
      disabled={submitting || amountCents <= 0 || !description.trim()}
    >
      {submitting ? 'Salvando...' : 'Salvar lançamento'}
    </Button>
  </form>
</DrawerModal>
