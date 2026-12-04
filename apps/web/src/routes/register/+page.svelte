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

  let name = $state('');
  let email = $state('');
  let password = $state('');
  let errorMsg = $state('');
  let submitting = $state(false);

  const showDemoButton = isDemoModeEnabled({
    publicEnableDemo: env.PUBLIC_ENABLE_DEMO,
    isDev: import.meta.env.DEV
  });

  async function handleRegister(e: SubmitEvent) {
    e.preventDefault();
    errorMsg = '';
    submitting = true;
    try {
      await app.register(name.trim(), email.trim(), password);
      await goto('/');
    } catch (err) {
      errorMsg =
        err instanceof ApiError
          ? err.problem.detail
          : 'Não foi possível criar conta. Verifique a API ou teste o modo Demo.';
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
      <h1 class="text-2xl font-bold tracking-tight">Criar conta no fin4ncy</h1>
      <p class="text-sm text-muted-foreground">
        Suas categorias padrão e motor de IA começam prontos no primeiro acesso.
      </p>
    </div>

    <Card class="p-5 space-y-4">
      <form onsubmit={handleRegister} class="space-y-4">
        <div class="space-y-1.5">
          <Label for="reg-name">Nome</Label>
          <Input
            id="reg-name"
            type="text"
            autocomplete="name"
            placeholder="Marina Silva"
            bind:value={name}
            required
          />
        </div>

        <div class="space-y-1.5">
          <Label for="reg-email">E-mail</Label>
          <Input
            id="reg-email"
            type="email"
            autocomplete="email"
            placeholder="voce@exemplo.com"
            bind:value={email}
            required
          />
        </div>

        <div class="space-y-1.5">
          <Label for="reg-password">Senha (mín. 8 caracteres)</Label>
          <Input
            id="reg-password"
            type="password"
            autocomplete="new-password"
            minlength={8}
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
          {submitting ? 'Criando conta...' : 'Criar conta'}
        </Button>
      </form>

      {#if showDemoButton}
        <Button variant="secondary" size="lg" class="w-full" onclick={handleDemo}>
          <Sparkles class="h-4 w-4 text-primary" />
          Explorar modo Demo
        </Button>
      {/if}
    </Card>

    <p class="text-center text-sm text-muted-foreground">
      Já possui conta?
      <a href="/login" class="font-semibold text-primary hover:underline">Entrar</a>
    </p>
  </div>
</div>
