<script lang="ts">
  import { goto } from '$app/navigation';
  import { env } from '$env/dynamic/public';
  import { Sparkles } from 'lucide-svelte';
  import { ApiError } from '$lib/api/client';
  import { app } from '$lib/stores/app.svelte';
  import { isDemoModeEnabled } from '$lib/utils';
  import Button from '$lib/components/ui/Button.svelte';
  import Card from '$lib/components/ui/Card.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  import Label from '$lib/components/ui/Label.svelte';

  let email = $state('');
  let password = $state('');
  let errorMsg = $state('');
  let submitting = $state(false);

  const showDemoButton = isDemoModeEnabled({
    publicEnableDemo: env.PUBLIC_ENABLE_DEMO,
    isDev: import.meta.env.DEV
  });

  async function handleLogin(e: SubmitEvent) {
    e.preventDefault();
    errorMsg = '';
    submitting = true;
    try {
      await app.login(email.trim(), password);
      await goto('/');
    } catch (err) {
      errorMsg =
        err instanceof ApiError
          ? err.problem.detail
          : 'Não foi possível entrar. Tente o modo Demo ou verifique a API.';
    } finally {
      submitting = false;
    }
  }

  async function handleDemo() {
    app.enterDemoMode();
    await goto('/');
  }
</script>

<div class="flex min-h-dvh flex-col items-center justify-center px-4 py-8">
  <div class="w-full max-w-sm space-y-6">
    <div class="text-center space-y-2">
      <div
        class="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-primary text-xl font-bold text-primary-foreground shadow-md shadow-primary/25"
      >
        f4
      </div>
      <h1 class="text-2xl font-bold tracking-tight">Entrar no fin4ncy</h1>
      <p class="text-sm text-muted-foreground">
        Finanças pessoais IA-first e Mobile-first com categorização inteligente.
      </p>
    </div>

    <Card class="p-5 space-y-4">
      <form onsubmit={handleLogin} class="space-y-4">
        <div class="space-y-1.5">
          <Label for="login-email">E-mail</Label>
          <Input
            id="login-email"
            type="email"
            autocomplete="email"
            placeholder="voce@exemplo.com"
            bind:value={email}
            required
          />
        </div>

        <div class="space-y-1.5">
          <Label for="login-password">Senha</Label>
          <Input
            id="login-password"
            type="password"
            autocomplete="current-password"
            placeholder="••••••••"
            bind:value={password}
            required
          />
        </div>

        {#if errorMsg}
          <p class="rounded-xl bg-destructive/12 px-3 py-2 text-xs text-destructive" role="alert">
            {errorMsg}
          </p>
        {/if}

        <Button type="submit" size="lg" class="w-full" disabled={submitting}>
          {submitting ? 'Entrando...' : 'Entrar'}
        </Button>
      </form>

      {#if showDemoButton}
        <div class="relative py-1">
          <div class="absolute inset-0 flex items-center">
            <span class="w-full border-t border-border"></span>
          </div>
          <div class="relative flex justify-center text-xs uppercase">
            <span class="bg-card px-2 text-muted-foreground">ou</span>
          </div>
        </div>

        <Button variant="secondary" size="lg" class="w-full" onclick={handleDemo}>
          <Sparkles class="h-4 w-4 text-primary" />
          Explorar modo Demo
        </Button>
      {/if}
    </Card>

    <p class="text-center text-sm text-muted-foreground">
      Ainda não tem conta?
      <a href="/register" class="font-semibold text-primary hover:underline">Criar conta</a>
    </p>
  </div>
</div>
