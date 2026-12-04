<script lang="ts">
  import type { Snippet } from 'svelte';
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import {
    AlertTriangle,
    Bot,
    Eye,
    EyeOff,
    Home,
    ListOrdered,
    LogOut,
    Moon,
    PanelLeftClose,
    PanelLeftOpen,
    PieChart,
    Plus,
    RefreshCw,
    Sparkles,
    Sun,
    Tags,
    Trash2,
    WifiOff
  } from 'lucide-svelte';
  import { app } from '$lib/stores/app.svelte';
  import { outbox } from '$lib/stores/outbox.svelte';
  import { theme } from '$lib/stores/theme.svelte';
  import { cn } from '$lib/utils';
  import Badge from './ui/Badge.svelte';
  import Button from './ui/Button.svelte';

  let { children }: { children: Snippet } = $props();

  const navItems = [
    { href: '/', label: 'Início', icon: Home },
    { href: '/transactions', label: 'Extrato', icon: ListOrdered },
    { href: '/copilot', label: 'Copiloto', icon: Bot },
    { href: '/budgets', label: 'Orçamentos', icon: PieChart },
    { href: '/categories', label: 'Categorias', icon: Tags }
  ] as const;

  const showSyncStatus = $derived(
    !outbox.isOnline || outbox.pendingCount > 0 || outbox.failedCount > 0
  );

  const pathname = $derived(page.url.pathname);

  function isActive(href: string): boolean {
    if (href === '/') return pathname === '/';
    return pathname.startsWith(href);
  }

  async function handleLogout() {
    await app.logout();
    await goto('/login');
  }
</script>

<div class="flex min-h-dvh w-full bg-background text-foreground">
  <!-- Desktop Collapsible Sidebar -->
  <aside
    class={cn(
      'hidden md:flex md:flex-col md:border-r md:border-border md:bg-card/60 md:backdrop-blur-sm transition-all duration-200 sticky top-0 h-dvh shrink-0',
      app.sidebarCollapsed ? 'md:w-20' : 'md:w-64'
    )}
  >
    <div class="flex h-16 items-center justify-between px-4 border-b border-border/60">
      <a href="/" class="flex items-center gap-2.5 min-w-0">
        <div
          class="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground font-bold shadow-xs"
        >
          f4
        </div>
        {#if !app.sidebarCollapsed}
          <div class="truncate">
            <p class="text-base font-bold tracking-tight leading-none">fin4ncy</p>
            <p class="text-[11px] text-muted-foreground mt-0.5">IA-First Finance</p>
          </div>
        {/if}
      </a>
      <button
        type="button"
        onclick={() => (app.sidebarCollapsed = !app.sidebarCollapsed)}
        aria-label={app.sidebarCollapsed ? 'Expandir menu' : 'Recolher menu'}
        class="inline-flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer"
      >
        {#if app.sidebarCollapsed}
          <PanelLeftOpen class="h-4 w-4" />
        {:else}
          <PanelLeftClose class="h-4 w-4" />
        {/if}
      </button>
    </div>

    <div class="p-3">
      <Button
        class="w-full"
        onclick={() => (app.quickAddOpen = true)}
        title="Novo lançamento"
      >
        <Plus class="h-4 w-4" />
        {#if !app.sidebarCollapsed}
          <span>Novo lançamento</span>
        {/if}
      </Button>
    </div>

    <nav class="flex-1 space-y-1 px-3 py-1" aria-label="Navegação principal">
      {#each navItems as item (item.href)}
        {@const active = isActive(item.href)}
        <a
          href={item.href}
          class={cn(
            'flex min-h-11 items-center gap-3 rounded-xl px-3 text-sm font-medium transition-colors',
            active
              ? 'bg-primary/12 text-primary'
              : 'text-muted-foreground hover:bg-accent hover:text-foreground',
            app.sidebarCollapsed && 'justify-center px-0'
          )}
          title={item.label}
        >
          <item.icon class="h-5 w-5 shrink-0" />
          {#if !app.sidebarCollapsed}
            <span class="truncate">{item.label}</span>
            {#if item.href === '/transactions' && app.summary.needs_review_count > 0}
              <Badge variant="review" class="ml-auto">{app.summary.needs_review_count}</Badge>
            {/if}
          {/if}
        </a>
      {/each}
    </nav>

    <div class="border-t border-border/60 p-3 space-y-2">
      {#if showSyncStatus}
        <div
          class={cn(
            'rounded-xl border px-3 py-2 text-xs',
            !outbox.isOnline
              ? 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300'
              : 'border-sky-500/30 bg-sky-500/10 text-sky-800 dark:text-sky-300',
            app.sidebarCollapsed && 'px-1.5 text-center'
          )}
        >
          {#if app.sidebarCollapsed}
            <button
              type="button"
              onclick={() => app.syncOutboxNow()}
              disabled={outbox.syncing || !outbox.isOnline || outbox.pendingCount === 0}
              title={!outbox.isOnline
                ? `Offline (${outbox.pendingCount} na fila)`
                : `${outbox.pendingCount} pendente(s) — sincronizar agora`}
              class="mx-auto flex h-8 w-8 items-center justify-center rounded-lg cursor-pointer disabled:opacity-60"
            >
              {#if !outbox.isOnline}
                <WifiOff class="h-4 w-4" />
              {:else}
                <RefreshCw class={cn('h-4 w-4', outbox.syncing && 'animate-spin')} />
              {/if}
            </button>
          {:else}
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-1.5 font-semibold min-w-0">
                {#if !outbox.isOnline}
                  <WifiOff class="h-3.5 w-3.5 shrink-0" />
                  <span class="truncate">Offline</span>
                {:else}
                  <RefreshCw class={cn('h-3.5 w-3.5 shrink-0', outbox.syncing && 'animate-spin')} />
                  <span class="truncate">Fila local</span>
                {/if}
              </div>
              {#if outbox.pendingCount > 0}
                <Badge variant="review" class="text-[10px] px-1.5 py-0">
                  {outbox.pendingCount}
                </Badge>
              {/if}
            </div>
            {#if outbox.pendingCount > 0}
              <p class="mt-1 text-[11px] opacity-85">
                {outbox.pendingCount} lançamento(s) aguardando envio.
              </p>
              {#if outbox.failedCount > 0}
                <div class="mt-2 rounded-lg border border-destructive/30 bg-destructive/10 p-2 text-[11px] text-destructive">
                  <div class="flex items-center gap-1 font-semibold">
                    <AlertTriangle class="h-3 w-3 shrink-0" />
                    <span>{outbox.failedCount} com falha</span>
                  </div>
                  <div class="mt-1.5 flex gap-1.5">
                    <button
                      type="button"
                      onclick={() => void outbox.retryFailed()}
                      disabled={outbox.syncing || !outbox.isOnline}
                      class="flex-1 rounded-md bg-background/90 px-2 py-1 text-[10px] font-semibold text-foreground hover:bg-background disabled:opacity-50 cursor-pointer"
                    >
                      Reenviar
                    </button>
                    <button
                      type="button"
                      onclick={() => void outbox.discardFailed()}
                      disabled={outbox.syncing}
                      class="inline-flex items-center justify-center gap-1 rounded-md bg-destructive/15 px-2 py-1 text-[10px] font-semibold text-destructive hover:bg-destructive/25 disabled:opacity-50 cursor-pointer"
                    >
                      <Trash2 class="h-2.5 w-2.5" />
                      Descartar
                    </button>
                  </div>
                </div>
              {/if}
              <button
                type="button"
                onclick={() => app.syncOutboxNow()}
                disabled={outbox.syncing || !outbox.isOnline}
                class="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-background/80 px-2.5 py-1.5 text-[11px] font-semibold text-foreground shadow-2xs transition hover:bg-background disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw class={cn('h-3 w-3', outbox.syncing && 'animate-spin')} />
                {outbox.syncing ? 'Sincronizando...' : 'Sincronizar agora'}
              </button>
            {/if}
          {/if}
        </div>
      {/if}

      {#if app.isDemoMode && !app.sidebarCollapsed}
        <div class="rounded-xl bg-indigo-500/10 px-3 py-2 text-xs text-indigo-700 dark:text-indigo-300">
          <div class="flex items-center gap-1.5 font-semibold">
            <Sparkles class="h-3.5 w-3.5" />
            Modo Demo Local
          </div>
        </div>
      {/if}

      <div class={cn('flex items-center gap-1', app.sidebarCollapsed ? 'flex-col' : 'justify-between')}>
        <button
          type="button"
          onclick={() => (app.hideValues = !app.hideValues)}
          aria-label={app.hideValues ? 'Mostrar valores' : 'Ocultar valores'}
          class="inline-flex h-10 w-10 items-center justify-center rounded-xl text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer"
        >
          {#if app.hideValues}
            <EyeOff class="h-4.5 w-4.5" />
          {:else}
            <Eye class="h-4.5 w-4.5" />
          {/if}
        </button>
        <button
          type="button"
          onclick={() => theme.toggle()}
          aria-label="Alternar tema"
          class="inline-flex h-10 w-10 items-center justify-center rounded-xl text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer"
        >
          {#if theme.resolved === 'dark'}
            <Sun class="h-4.5 w-4.5" />
          {:else}
            <Moon class="h-4.5 w-4.5" />
          {/if}
        </button>
        <button
          type="button"
          onclick={handleLogout}
          aria-label="Sair"
          class="inline-flex h-10 w-10 items-center justify-center rounded-xl text-muted-foreground hover:bg-destructive/15 hover:text-destructive cursor-pointer"
        >
          <LogOut class="h-4.5 w-4.5" />
        </button>
      </div>
    </div>
  </aside>

  <!-- Main Column -->
  <div class="flex min-w-0 flex-1 flex-col">
    <!-- Mobile Top Bar -->
    <header
      class="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-border/60 bg-background/85 px-4 backdrop-blur-md md:hidden safe-pt"
    >
      <a href="/" class="flex items-center gap-2">
        <span
          class="flex h-8 w-8 items-center justify-center rounded-xl bg-primary text-xs font-bold text-primary-foreground"
        >
          f4
        </span>
        <span class="text-base font-bold tracking-tight">fin4ncy</span>
        {#if app.isDemoMode}
          <Badge variant="ai" class="text-[10px] px-2">Demo</Badge>
        {/if}
      </a>

      <div class="flex items-center gap-1">
        <a
          href="/categories"
          aria-label="Categorias"
          class={cn(
            'inline-flex h-11 w-11 items-center justify-center rounded-xl hover:bg-accent',
            isActive('/categories') ? 'text-primary' : 'text-muted-foreground'
          )}
        >
          <Tags class="h-5 w-5" />
        </a>
        <button
          type="button"
          onclick={() => (app.hideValues = !app.hideValues)}
          aria-label={app.hideValues ? 'Mostrar valores' : 'Ocultar valores'}
          class="inline-flex h-11 w-11 items-center justify-center rounded-xl text-muted-foreground hover:bg-accent cursor-pointer"
        >
          {#if app.hideValues}
            <EyeOff class="h-5 w-5" />
          {:else}
            <Eye class="h-5 w-5" />
          {/if}
        </button>
        <button
          type="button"
          onclick={() => theme.toggle()}
          aria-label="Alternar tema"
          class="inline-flex h-11 w-11 items-center justify-center rounded-xl text-muted-foreground hover:bg-accent cursor-pointer"
        >
          {#if theme.resolved === 'dark'}
            <Sun class="h-5 w-5" />
          {:else}
            <Moon class="h-5 w-5" />
          {/if}
        </button>
        <button
          type="button"
          onclick={handleLogout}
          aria-label="Sair"
          class="inline-flex h-11 w-11 items-center justify-center rounded-xl text-muted-foreground hover:text-destructive cursor-pointer"
        >
          <LogOut class="h-5 w-5" />
        </button>
      </div>
    </header>

    <!-- Offline / Outbox Pending Banner (Mobile & Tablet) -->
    {#if showSyncStatus}
      <div
        role="status"
        class={cn(
          'flex items-center justify-between gap-2 border-b px-4 py-2 text-xs md:hidden',
          !outbox.isOnline
            ? 'border-amber-500/30 bg-amber-500/12 text-amber-900 dark:text-amber-200'
            : 'border-sky-500/30 bg-sky-500/12 text-sky-900 dark:text-sky-200'
        )}
      >
        <div class="flex items-center gap-2 min-w-0">
          {#if !outbox.isOnline}
            <WifiOff class="h-4 w-4 shrink-0" />
            <span class="truncate font-medium">
              Offline{outbox.pendingCount > 0 ? ` • ${outbox.pendingCount} pendente(s)` : ''}
            </span>
          {:else}
            <RefreshCw class={cn('h-4 w-4 shrink-0', outbox.syncing && 'animate-spin')} />
            <span class="truncate font-medium">
              {outbox.pendingCount} lançamento(s) na fila
            </span>
          {/if}
        </div>

        <div class="flex items-center gap-1.5 shrink-0">
          {#if outbox.failedCount > 0}
            <Badge variant="expense" class="text-[10px] px-1.5 py-0">
              {outbox.failedCount} falha(s)
            </Badge>
            <button
              type="button"
              onclick={() => void outbox.retryFailed()}
              disabled={outbox.syncing || !outbox.isOnline}
              class="inline-flex shrink-0 items-center rounded-lg bg-background/85 px-2 py-1 text-[11px] font-semibold text-foreground shadow-2xs disabled:opacity-50 cursor-pointer"
            >
              Reenviar
            </button>
            <button
              type="button"
              onclick={() => void outbox.discardFailed()}
              disabled={outbox.syncing}
              class="inline-flex shrink-0 items-center rounded-lg bg-destructive/15 px-2 py-1 text-[11px] font-semibold text-destructive disabled:opacity-50 cursor-pointer"
            >
              Descartar
            </button>
          {:else if outbox.pendingCount > 0}
            <button
              type="button"
              onclick={() => app.syncOutboxNow()}
              disabled={outbox.syncing || !outbox.isOnline}
              class="inline-flex shrink-0 items-center gap-1 rounded-lg bg-background/85 px-2.5 py-1 text-[11px] font-semibold text-foreground shadow-2xs disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw class={cn('h-3 w-3', outbox.syncing && 'animate-spin')} />
              {outbox.syncing ? 'Sincronizando...' : 'Sincronizar'}
            </button>
          {/if}
        </div>
      </div>
    {/if}

    <!-- Page Content -->
    <main
      class="mx-auto w-full max-w-5xl flex-1 px-4 pt-4 pb-[calc(5.5rem+env(safe-area-inset-bottom))] md:px-8 md:py-6"
    >
      {@render children()}
    </main>
  </div>

  <!-- Mobile Bottom Navigation Bar (Thumb Zone) -->
  <nav
    aria-label="Navegação inferior"
    class="fixed inset-x-0 bottom-0 z-40 border-t border-border/80 bg-card/95 backdrop-blur-md md:hidden safe-pb"
  >
    <div class="mx-auto grid h-16 max-w-md grid-cols-5 items-center px-1">
      <a
        href="/"
        class={cn(
          'flex min-h-11 flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] font-medium transition-colors',
          isActive('/') ? 'text-primary' : 'text-muted-foreground'
        )}
      >
        <Home class="h-5 w-5" />
        <span>Início</span>
      </a>

      <a
        href="/transactions"
        class={cn(
          'relative flex min-h-11 flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] font-medium transition-colors',
          isActive('/transactions') ? 'text-primary' : 'text-muted-foreground'
        )}
      >
        <ListOrdered class="h-5 w-5" />
        <span>Extrato</span>
        {#if app.summary.needs_review_count > 0}
          <span
            class="absolute top-1 right-3 flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 text-[10px] font-bold text-white"
          >
            {app.summary.needs_review_count}
          </span>
        {/if}
      </a>

      <!-- Central FAB: + Novo -->
      <div class="flex items-center justify-center">
        <button
          type="button"
          onclick={() => (app.quickAddOpen = true)}
          aria-label="Novo lançamento"
          class="-mt-5 flex h-14 w-14 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg shadow-primary/30 ring-4 ring-background transition-transform active:scale-95 cursor-pointer"
        >
          <Plus class="h-7 w-7" />
        </button>
      </div>

      <a
        href="/copilot"
        class={cn(
          'flex min-h-11 flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] font-medium transition-colors',
          isActive('/copilot') ? 'text-primary' : 'text-muted-foreground'
        )}
      >
        <Bot class="h-5 w-5" />
        <span>Copiloto</span>
      </a>

      <a
        href="/budgets"
        class={cn(
          'flex min-h-11 flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] font-medium transition-colors',
          isActive('/budgets') ? 'text-primary' : 'text-muted-foreground'
        )}
      >
        <PieChart class="h-5 w-5" />
        <span>Orçamentos</span>
      </a>
    </div>
  </nav>
</div>
