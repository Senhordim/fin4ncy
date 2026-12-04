<script lang="ts">
  import '../app.css';
  import type { Snippet } from 'svelte';
  import { onMount } from 'svelte';
  import { browser } from '$app/environment';
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { app } from '$lib/stores/app.svelte';
  import { theme } from '$lib/stores/theme.svelte';
  import AppShell from '$lib/components/AppShell.svelte';
  import QuickAddDrawer from '$lib/components/QuickAddDrawer.svelte';
  import CategoryPickerDrawer from '$lib/components/CategoryPickerDrawer.svelte';
  import Toaster from '$lib/components/ui/Toaster.svelte';

  let { children }: { children: Snippet } = $props();

  const isAuthRoute = $derived(
    page.url.pathname.startsWith('/login') || page.url.pathname.startsWith('/register')
  );
  const isOfflineRoute = $derived(page.url.pathname.startsWith('/offline'));

  onMount(async () => {
    theme.init();
    if (browser) {
      void import('virtual:pwa-register')
        .then(({ registerSW }) => {
          registerSW({ immediate: true });
        })
        .catch(() => {
          // ignore SW registration failure in unsupported environments
        });
    }
    await app.bootstrap();
    if (page.url.searchParams.get('quickAdd') === '1' && app.isAuthenticated) {
      app.quickAddOpen = true;
    }
  });

  $effect(() => {
    if (!app.bootstrapped || isOfflineRoute) return;
    if (!app.isAuthenticated && !isAuthRoute) {
      void goto('/login');
    } else if (app.isAuthenticated && isAuthRoute) {
      void goto('/');
    }
  });
</script>

{#if isAuthRoute || isOfflineRoute}
  <div class="min-h-dvh bg-background text-foreground">
    {@render children()}
  </div>
{:else if !app.bootstrapped}
  <div class="flex min-h-dvh items-center justify-center bg-background">
    <div class="flex flex-col items-center gap-3">
      <div
        class="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary text-lg font-bold text-primary-foreground animate-pulse"
      >
        f4
      </div>
      <p class="text-xs text-muted-foreground">Carregando fin4ncy...</p>
    </div>
  </div>
{:else if app.isAuthenticated}
  <AppShell>
    {@render children()}
  </AppShell>
  <QuickAddDrawer />
  <CategoryPickerDrawer />
{/if}

<Toaster />
