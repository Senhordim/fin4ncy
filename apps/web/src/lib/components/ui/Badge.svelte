<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { HTMLAttributes } from 'svelte/elements';
  import { cn } from '$lib/utils';

  type Variant =
    | 'default'
    | 'secondary'
    | 'outline'
    | 'destructive'
    | 'ai'
    | 'review'
    | 'rule'
    | 'income'
    | 'expense';

  let {
    variant = 'default',
    class: className = '',
    children,
    ...rest
  }: HTMLAttributes<HTMLSpanElement> & {
    variant?: Variant;
    children?: Snippet;
  } = $props();

  const variants: Record<Variant, string> = {
    default: 'border-transparent bg-primary text-primary-foreground',
    secondary: 'border-transparent bg-secondary text-secondary-foreground',
    outline: 'border-border text-foreground bg-transparent',
    destructive: 'border-transparent bg-destructive/15 text-destructive',
    ai: 'border-indigo-500/20 bg-indigo-500/12 text-indigo-700 dark:text-indigo-300',
    review: 'border-amber-500/30 bg-amber-500/15 text-amber-800 dark:text-amber-300',
    rule: 'border-sky-500/20 bg-sky-500/12 text-sky-700 dark:text-sky-300',
    income: 'border-emerald-500/20 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
    expense: 'border-rose-500/20 bg-rose-500/12 text-rose-700 dark:text-rose-300'
  };
</script>

<span
  class={cn(
    'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium whitespace-nowrap',
    variants[variant],
    className
  )}
  {...rest}
>
  {#if children}
    {@render children()}
  {/if}
</span>
