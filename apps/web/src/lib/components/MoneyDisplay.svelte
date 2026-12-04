<script lang="ts">
  import { DEFAULT_CURRENCY, formatCents } from '@fin4ncy/shared';
  import { app } from '$lib/stores/app.svelte';
  import { cn } from '$lib/utils';

  let {
    cents,
    currency = DEFAULT_CURRENCY,
    kind = 'neutral',
    showSign = false,
    class: className = ''
  }: {
    cents: number;
    currency?: string;
    kind?: 'neutral' | 'income' | 'expense' | 'transfer';
    showSign?: boolean;
    class?: string;
  } = $props();

  const formatted = $derived.by(() => {
    if (app.hideValues) return 'R$ •••••';
    const absText = formatCents(Math.abs(cents), currency);
    if (kind === 'income' || (showSign && cents > 0)) return `+${absText}`;
    if (kind === 'expense' || cents < 0) return `-${absText}`;
    return absText;
  });

  const colorClass = $derived.by(() => {
    if (kind === 'income') return 'text-emerald-600 dark:text-emerald-400';
    if (kind === 'expense') return 'text-rose-600 dark:text-rose-400';
    if (kind === 'transfer') return 'text-sky-600 dark:text-sky-400';
    return '';
  });
</script>

<span class={cn('tabular-nums font-semibold tracking-tight', colorClass, className)}>
  {formatted}
</span>
