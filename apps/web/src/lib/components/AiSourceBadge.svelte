<script lang="ts">
  import { AlertTriangle, Sparkles, SlidersHorizontal, HelpCircle } from 'lucide-svelte';
  import type { CategorizationSource } from '@fin4ncy/shared';
  import Badge from './ui/Badge.svelte';

  let {
    source,
    confidence = null,
    needsReview = false
  }: {
    source: CategorizationSource;
    confidence?: number | null;
    needsReview?: boolean;
  } = $props();

  const pct = $derived(confidence !== null ? Math.round(confidence * 100) : null);
</script>

{#if needsReview || source === 'uncategorized'}
  <Badge variant="review" title="Toque para revisar ou corrigir categoria">
    <AlertTriangle class="h-3 w-3" />
    {source === 'uncategorized' ? 'Sem categoria' : `Revisar${pct ? ` ${pct}%` : ''}`}
  </Badge>
{:else if source === 'ai_llm' || source === 'ai_semantic'}
  <Badge variant="ai" title="Sugerido por IA — toque para ajustar">
    <Sparkles class="h-3 w-3" />
    IA {pct ? `${pct}%` : ''}
  </Badge>
{:else if source === 'rule'}
  <Badge variant="rule" title="Categorizado por regra determinística">
    <SlidersHorizontal class="h-3 w-3" />
    Regra
  </Badge>
{:else if source !== 'user'}
  <Badge variant="outline">
    <HelpCircle class="h-3 w-3" />
    Manual
  </Badge>
{/if}
