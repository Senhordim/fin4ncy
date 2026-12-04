<script lang="ts">
  import type { Snippet } from 'svelte';
  import { X } from 'lucide-svelte';
  import { cn } from '$lib/utils';

  let {
    open = $bindable(false),
    title,
    description = '',
    class: className = '',
    onClose,
    children
  }: {
    open: boolean;
    title: string;
    description?: string;
    class?: string;
    onClose?: () => void;
    children: Snippet;
  } = $props();

  function close() {
    open = false;
    onClose?.();
  }

  function handleKeydown(e: KeyboardEvent) {
    if (open && e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  }
</script>

<svelte:window onkeydown={handleKeydown} />

{#if open}
  <div
    class="fixed inset-0 z-50 flex items-end justify-center md:items-center"
    role="dialog"
    aria-modal="true"
    aria-label={title}
  >
    <button
      type="button"
      aria-label="Fechar janela"
      class="fixed inset-0 bg-black/50 backdrop-blur-[2px] transition-opacity"
      onclick={close}
    ></button>

    <div
      class={cn(
        'relative z-10 flex max-h-[88dvh] w-full flex-col rounded-t-3xl border border-border bg-card text-card-foreground shadow-xl md:max-w-lg md:rounded-2xl overscroll-contain',
        className
      )}
    >
      <div class="mx-auto mt-2.5 h-1.5 w-12 rounded-full bg-muted md:hidden"></div>

      <div class="flex items-start justify-between gap-3 px-5 pt-4 pb-3 border-b border-border/60">
        <div class="min-w-0">
          <h2 class="text-base font-semibold tracking-tight">{title}</h2>
          {#if description}
            <p class="mt-0.5 text-xs text-muted-foreground">{description}</p>
          {/if}
        </div>
        <button
          type="button"
          onclick={close}
          aria-label="Fechar"
          class="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer"
        >
          <X class="h-5 w-5" />
        </button>
      </div>

      <div class="overflow-y-auto px-5 py-4 safe-pb">
        {@render children()}
      </div>
    </div>
  </div>
{/if}
