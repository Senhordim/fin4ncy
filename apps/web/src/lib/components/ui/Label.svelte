<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { HTMLLabelAttributes } from 'svelte/elements';
  import { cn } from '$lib/utils';

  let {
    class: className = '',
    children,
    ...rest
  }: HTMLLabelAttributes & {
    children?: Snippet;
  } = $props();
</script>

<label
  class={cn('text-xs font-medium text-muted-foreground leading-none', className)}
  {...rest}
>
  {#if children}
    {@render children()}
  {/if}
</label>
