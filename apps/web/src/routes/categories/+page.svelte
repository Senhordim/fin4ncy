<script lang="ts">
  import { Plus, SlidersHorizontal, Tags, Trash2 } from 'lucide-svelte';
  import { app } from '$lib/stores/app.svelte';
  import { cn } from '$lib/utils';
  import Card from '$lib/components/ui/Card.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Badge from '$lib/components/ui/Badge.svelte';
  import DrawerModal from '$lib/components/ui/DrawerModal.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  import Label from '$lib/components/ui/Label.svelte';
  import CategoryIcon from '$lib/components/CategoryIcon.svelte';

  let activeTab = $state<'categories' | 'rules'>('categories');

  // Nova categoria
  let catModalOpen = $state(false);
  let catName = $state('');
  let catKind = $state<'expense' | 'income'>('expense');
  let catParentId = $state<string>('');
  let catColor = $state('#6366F1');

  // Nova regra
  let ruleModalOpen = $state(false);
  let ruleName = $state('');
  let ruleOperator = $state<'contains' | 'equals' | 'starts_with' | 'regex'>('contains');
  let ruleValue = $state('');
  let ruleCategoryId = $state('');

  const parentCategories = $derived(app.categories.filter((c) => c.level === 1));
  const expenseTree = $derived(
    parentCategories
      .filter((c) => c.kind === 'expense')
      .map((parent) => ({
        parent,
        children: app.categories.filter((c) => c.parent_id === parent.id)
      }))
  );
  const incomeTree = $derived(
    parentCategories
      .filter((c) => c.kind === 'income')
      .map((parent) => ({
        parent,
        children: app.categories.filter((c) => c.parent_id === parent.id)
      }))
  );

  async function handleCreateCategory(e: SubmitEvent) {
    e.preventDefault();
    if (!catName.trim()) return;
    await app.createCategory({
      name: catName.trim(),
      kind: catKind,
      parent_id: catParentId || null,
      icon: 'tag',
      color: catColor
    });
    catName = '';
    catParentId = '';
    catModalOpen = false;
  }

  async function handleCreateRule(e: SubmitEvent) {
    e.preventDefault();
    if (!ruleName.trim() || !ruleValue.trim() || !ruleCategoryId) return;
    await app.createRule({
      name: ruleName.trim(),
      category_id: ruleCategoryId,
      match_field: 'description',
      match_operator: ruleOperator,
      match_value: ruleValue.trim(),
      priority: 50
    });
    ruleName = '';
    ruleValue = '';
    ruleCategoryId = '';
    ruleModalOpen = false;
  }
</script>

<div class="space-y-5">
  <div class="flex items-center justify-between gap-2">
    <div>
      <h1 class="text-xl font-bold tracking-tight md:text-2xl">Categorias & Regras</h1>
      <p class="text-xs text-muted-foreground">
        Hierarquia em até 2 níveis e regras determinísticas (Camada 1 do motor híbrido).
      </p>
    </div>

    {#if activeTab === 'categories'}
      <Button size="sm" onclick={() => (catModalOpen = true)}>
        <Plus class="h-4 w-4" />
        Nova categoria
      </Button>
    {:else}
      <Button size="sm" onclick={() => (ruleModalOpen = true)}>
        <Plus class="h-4 w-4" />
        Nova regra
      </Button>
    {/if}
  </div>

  <!-- Tabs -->
  <div class="grid grid-cols-2 gap-1.5 rounded-2xl bg-secondary p-1 max-w-md">
    <button
      type="button"
      onclick={() => (activeTab = 'categories')}
      class={cn(
        'flex min-h-10 items-center justify-center gap-2 rounded-xl text-xs font-semibold transition-all cursor-pointer',
        activeTab === 'categories' ? 'bg-card text-foreground shadow-xs' : 'text-muted-foreground'
      )}
    >
      <Tags class="h-4 w-4" />
      Categorias ({app.categories.length})
    </button>
    <button
      type="button"
      onclick={() => (activeTab = 'rules')}
      class={cn(
        'flex min-h-10 items-center justify-center gap-2 rounded-xl text-xs font-semibold transition-all cursor-pointer',
        activeTab === 'rules' ? 'bg-card text-foreground shadow-xs' : 'text-muted-foreground'
      )}
    >
      <SlidersHorizontal class="h-4 w-4" />
      Regras ({app.rules.length})
    </button>
  </div>

  {#if activeTab === 'categories'}
    <div class="space-y-5">
      <section class="space-y-2.5">
        <h2 class="text-xs font-semibold uppercase tracking-wider text-muted-foreground px-1">
          Despesas
        </h2>
        <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
          {#each expenseTree as group (group.parent.id)}
            <Card class="p-4 space-y-2.5">
              <div class="flex items-center gap-3">
                <CategoryIcon icon={group.parent.icon} color={group.parent.color} />
                <div class="min-w-0 flex-1">
                  <p class="font-semibold text-sm">{group.parent.name}</p>
                  <p class="text-[11px] text-muted-foreground">
                    {group.children.length} subcategoria(s)
                  </p>
                </div>
              </div>
              {#if group.children.length > 0}
                <div class="flex flex-wrap gap-1.5 pt-1">
                  {#each group.children as child (child.id)}
                    <Badge variant="secondary">{child.name}</Badge>
                  {/each}
                </div>
              {/if}
            </Card>
          {/each}
        </div>
      </section>

      <section class="space-y-2.5">
        <h2 class="text-xs font-semibold uppercase tracking-wider text-muted-foreground px-1">
          Receitas
        </h2>
        <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
          {#each incomeTree as group (group.parent.id)}
            <Card class="p-4 flex items-center gap-3">
              <CategoryIcon icon={group.parent.icon} color={group.parent.color} />
              <div class="min-w-0 flex-1">
                <p class="font-semibold text-sm">{group.parent.name}</p>
                <p class="text-[11px] text-muted-foreground">Receita</p>
              </div>
            </Card>
          {/each}
        </div>
      </section>
    </div>
  {:else}
    <div class="space-y-3">
      {#each app.rules as rule (rule.id)}
        {@const visual = app.getCategoryVisual(rule.category_id)}
        <Card class="flex items-center gap-3 p-4">
          <CategoryIcon icon={visual.icon} color={visual.color} size="sm" />
          <div class="min-w-0 flex-1">
            <p class="truncate text-sm font-semibold">{rule.name}</p>
            <div class="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              <Badge variant="rule">{rule.match_operator}</Badge>
              <code class="rounded bg-secondary px-1.5 py-0.5 text-[11px] text-foreground">
                {rule.match_value}
              </code>
              <span>→ {app.getCategoryLabel(rule.category_id)}</span>
            </div>
          </div>
          <button
            type="button"
            onclick={() => void app.deleteRule(rule.id)}
            aria-label={`Remover regra ${rule.name}`}
            class="inline-flex h-10 w-10 items-center justify-center rounded-xl text-muted-foreground hover:bg-destructive/15 hover:text-destructive cursor-pointer"
          >
            <Trash2 class="h-4 w-4" />
          </button>
        </Card>
      {:else}
        <Card class="p-8 text-center">
          <p class="text-sm font-medium">Nenhuma regra cadastrada</p>
          <p class="mt-1 text-xs text-muted-foreground">
            Regras determinísticas categorizam lançamentos instantaneamente antes da IA.
          </p>
        </Card>
      {/each}
    </div>
  {/if}
</div>

<!-- Modal Nova Categoria -->
<DrawerModal
  bind:open={catModalOpen}
  title="Nova categoria"
  description="Crie uma categoria principal (nível 1) ou subcategoria (nível 2)."
>
  <form onsubmit={handleCreateCategory} class="space-y-4">
    <div class="space-y-1.5">
      <Label for="cat-kind">Tipo</Label>
      <select
        id="cat-kind"
        bind:value={catKind}
        onchange={() => (catParentId = '')}
        class="flex min-h-11 w-full rounded-xl border border-input bg-background px-3 text-sm"
      >
        <option value="expense">Despesa</option>
        <option value="income">Receita</option>
      </select>
    </div>

    <div class="space-y-1.5">
      <Label for="cat-parent">Categoria pai (opcional)</Label>
      <select
        id="cat-parent"
        bind:value={catParentId}
        class="flex min-h-11 w-full rounded-xl border border-input bg-background px-3 text-sm"
      >
        <option value="">Nenhuma (Categoria nível 1)</option>
        {#each parentCategories.filter((c) => c.kind === catKind) as parent (parent.id)}
          <option value={parent.id}>{parent.name}</option>
        {/each}
      </select>
    </div>

    <div class="space-y-1.5">
      <Label for="cat-name">Nome</Label>
      <Input id="cat-name" bind:value={catName} placeholder="Ex.: Pets, Cafeterias..." required />
    </div>

    <div class="space-y-1.5">
      <Label for="cat-color">Cor</Label>
      <input
        id="cat-color"
        type="color"
        bind:value={catColor}
        class="h-11 w-full cursor-pointer rounded-xl border border-input bg-background p-1"
      />
    </div>

    <Button type="submit" size="lg" class="w-full">Criar categoria</Button>
  </form>
</DrawerModal>

<!-- Modal Nova Regra -->
<DrawerModal
  bind:open={ruleModalOpen}
  title="Nova regra de categorização"
  description="Regras determinísticas têm prioridade máxima no pipeline híbrido."
>
  <form onsubmit={handleCreateRule} class="space-y-4">
    <div class="space-y-1.5">
      <Label for="rule-name">Nome da regra</Label>
      <Input id="rule-name" bind:value={ruleName} placeholder="Ex.: Drogaria -> Farmácia" required />
    </div>

    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <div class="space-y-1.5">
        <Label for="rule-op">Operador</Label>
        <select
          id="rule-op"
          bind:value={ruleOperator}
          class="flex min-h-11 w-full rounded-xl border border-input bg-background px-3 text-sm"
        >
          <option value="contains">Contém</option>
          <option value="equals">Igual a</option>
          <option value="starts_with">Começa com</option>
          <option value="regex">Regex</option>
        </select>
      </div>

      <div class="space-y-1.5">
        <Label for="rule-val">Texto / Padrão</Label>
        <Input id="rule-val" bind:value={ruleValue} placeholder="Ex.: drogasil" required />
      </div>
    </div>

    <div class="space-y-1.5">
      <Label for="rule-cat">Categoria de destino</Label>
      <select
        id="rule-cat"
        bind:value={ruleCategoryId}
        class="flex min-h-11 w-full rounded-xl border border-input bg-background px-3 text-sm"
        required
      >
        <option value="" disabled>Selecione uma categoria...</option>
        {#each app.categories as cat (cat.id)}
          <option value={cat.id}>
            {cat.level === 2 ? `↳ ${app.getCategoryLabel(cat.id)}` : cat.name}
          </option>
        {/each}
      </select>
    </div>

    <Button type="submit" size="lg" class="w-full">Salvar regra</Button>
  </form>
</DrawerModal>
