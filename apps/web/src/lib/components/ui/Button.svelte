<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { HTMLButtonAttributes } from 'svelte/elements';
  import { cn } from '$lib/utils';

  type Variant = 'default' | 'secondary' | 'outline' | 'ghost' | 'destructive';
  type Size = 'default' | 'sm' | 'lg' | 'icon';

  let {
    variant = 'default',
    size = 'default',
    class: className = '',
    type = 'button',
    children,
    ...rest
  }: HTMLButtonAttributes & {
    variant?: Variant;
    size?: Size;
    children?: Snippet;
  } = $props();

  const variantClasses: Record<Variant, string> = {
    default: 'bg-primary text-primary-foreground shadow-xs hover:bg-primary/90 active:scale-[0.98]',
    secondary: 'bg-secondary text-secondary-foreground hover:bg-secondary/80 active:scale-[0.98]',
    outline:
      'border border-input bg-background hover:bg-accent hover:text-accent-foreground active:scale-[0.98]',
    ghost: 'hover:bg-accent hover:text-accent-foreground',
    destructive:
      'bg-destructive text-destructive-foreground shadow-xs hover:bg-destructive/90 active:scale-[0.98]'
  };

  const sizeClasses: Record<Size, string> = {
    default: 'min-h-11 px-4 py-2 text-sm',
    sm: 'min-h-9 px-3 text-xs',
    lg: 'min-h-12 px-6 text-base',
    icon: 'h-11 w-11 p-0'
  };
</script>

<button
  {type}
  class={cn(
    'inline-flex items-center justify-center gap-2 rounded-xl font-medium transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 cursor-pointer select-none',
    variantClasses[variant],
    sizeClasses[size],
    className
  )}
  {...rest}
>
  {#if children}
    {@render children()}
  {/if}
</button>
