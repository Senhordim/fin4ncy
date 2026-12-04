<script lang="ts">
  import { CheckCircle2, AlertCircle, Info, X } from 'lucide-svelte';
  import { toast } from '$lib/stores/toast.svelte';
  import { cn } from '$lib/utils';
</script>

{#if toast.items.length > 0}
  <div
    aria-live="polite"
    class="pointer-events-none fixed inset-x-3 bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-50 flex flex-col gap-2 md:inset-x-auto md:right-5 md:bottom-5 md:w-96"
  >
    {#each toast.items as item (item.id)}
      <div
        class={cn(
          'pointer-events-auto flex items-center gap-3 rounded-2xl border bg-card/95 p-3.5 text-card-foreground shadow-lg backdrop-blur-md',
          item.variant === 'error' && 'border-destructive/40',
          item.variant === 'success' && 'border-emerald-500/30'
        )}
      >
        <div class="shrink-0">
          {#if item.variant === 'success'}
            <CheckCircle2 class="h-5 w-5 text-emerald-500" />
          {:else if item.variant === 'error'}
            <AlertCircle class="h-5 w-5 text-destructive" />
          {:else}
            <Info class="h-5 w-5 text-primary" />
          {/if}
        </div>

        <div class="min-w-0 flex-1">
          <p class="text-sm font-medium leading-tight">{item.title}</p>
          {#if item.description}
            <p class="mt-0.5 text-xs text-muted-foreground line-clamp-2">{item.description}</p>
          {/if}
        </div>

        {#if item.action}
          <button
            type="button"
            onclick={() => {
              item.action?.onClick();
              toast.dismiss(item.id);
            }}
            class="min-h-9 shrink-0 rounded-xl bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground hover:bg-primary/90 cursor-pointer"
          >
            {item.action.label}
          </button>
        {/if}

        <button
          type="button"
          aria-label="Fechar notificação"
          onclick={() => toast.dismiss(item.id)}
          class="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-accent cursor-pointer"
        >
          <X class="h-4 w-4" />
        </button>
      </div>
    {/each}
  </div>
{/if}
