<script lang="ts">
  import { RefreshCw, WifiOff } from 'lucide-svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Card from '$lib/components/ui/Card.svelte';

  function handleRetry() {
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  }
</script>

<div class="flex min-h-dvh flex-col items-center justify-center bg-background px-4 py-8 text-foreground">
  <Card class="w-full max-w-sm space-y-5 p-6 text-center">
    <div
      class="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-500/15 text-amber-600 dark:text-amber-300"
    >
      <WifiOff class="h-7 w-7" />
    </div>

    <div class="space-y-1.5">
      <h1 class="text-xl font-bold tracking-tight">Você está offline</h1>
      <p class="text-sm text-muted-foreground">
        Não foi possível conectar ao fin4ncy agora. Seus lançamentos salvos na fila local serão
        sincronizados automaticamente assim que a conexão voltar.
      </p>
    </div>

    <div class="space-y-2.5 pt-1">
      <Button size="lg" class="w-full" onclick={handleRetry}>
        <RefreshCw class="h-4 w-4" />
        Tentar novamente
      </Button>
      <a
        href="/"
        class="inline-flex h-10 w-full items-center justify-center rounded-xl text-xs font-semibold text-muted-foreground transition hover:bg-accent hover:text-foreground"
      >
        Voltar ao início
      </a>
    </div>
  </Card>
</div>
