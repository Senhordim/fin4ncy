<script lang="ts">
  import { Check, Search } from 'lucide-svelte';
  import { app } from '$lib/stores/app.svelte';
  import { cn } from '$lib/utils';
  import DrawerModal from './ui/DrawerModal.svelte';
  import Input from './ui/Input.svelte';
  import CategoryIcon from './CategoryIcon.svelte';

  let search = $state('');

  const target = $derived(app.recategorizeTarget);
  const isOpen = $derived(app.recategorizeTxId !== null);

  const kindFilter = $derived(target?.type === 'income' ? 'income' : 'expense');

  const filteredParents = $derived.by(() => {
    const q = search.trim().toLowerCase();
    const parents = app.categories.filter((c) => c.level === 1 && c.kind === kindFilter);

    return parents
      .map((parent) => {
        const children = app.categories.filter(
          (c) => c.parent_id === parent.id && (!q || c.name.toLowerCase().includes(q))
        );
        const parentMatches = !q || parent.name.toLowerCase().includes(q);
        if (!parentMatches && children.length === 0) return null;
        return {
          parent,
          children: parentMatches && q ? app.categories.filter((c) => c.parent_id === parent.id) : children
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);
  });

  function selectCategory(categoryId: string) {
    if (!target) return;
    search = '';
    void app.recategorizeTransaction(target.id, categoryId);
  }
</script>

<DrawerModal
  open={isOpen}
  onClose={() => {
    app.recategorizeTxId = null;
    search = '';
  }}
  title="Recategorizar em 1 toque"
  description={target ? `${target.description} — a correção ensina a IA automaticamente.` : ''}
>
  <div class="space-y-4">
    <div class="relative">
      <Search class="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        bind:value={search}
        placeholder="Buscar categoria ou subcategoria..."
        class="pl-10"
      />
    </div>

    <div class="space-y-3 max-h-[55dvh] overflow-y-auto pr-1">
      {#each filteredParents as group (group.parent.id)}
        <div class="space-y-1">
          <button
            type="button"
            onclick={() => selectCategory(group.parent.id)}
            class={cn(
              'flex min-h-11 w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-accent cursor-pointer',
              target?.category_id === group.parent.id && 'bg-primary/10 text-primary'
            )}
          >
            <CategoryIcon icon={group.parent.icon} color={group.parent.color} size="sm" />
            <span class="flex-1 text-sm font-semibold">{group.parent.name}</span>
            {#if target?.category_id === group.parent.id}
              <Check class="h-4 w-4 text-primary" />
            {/if}
          </button>

          {#if group.children.length > 0}
            <div class="ml-5 space-y-1 border-l border-border/70 pl-3">
              {#each group.children as child (child.id)}
                <button
                  type="button"
                  onclick={() => selectCategory(child.id)}
                  class={cn(
                    'flex min-h-11 w-full items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left text-sm transition-colors hover:bg-accent cursor-pointer',
                    target?.category_id === child.id && 'bg-primary/10 font-medium text-primary'
                  )}
                >
                  <CategoryIcon icon={child.icon} color={child.color} size="sm" />
                  <span class="flex-1">{child.name}</span>
                  {#if target?.category_id === child.id}
                    <Check class="h-4 w-4 text-primary" />
                  {/if}
                </button>
              {/each}
            </div>
          {/if}
        </div>
      {:else}
        <p class="py-8 text-center text-sm text-muted-foreground">
          Nenhuma categoria encontrada para "{search}".
        </p>
      {/each}
    </div>
  </div>
</DrawerModal>
