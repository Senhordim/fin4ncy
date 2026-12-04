<script lang="ts">
  import { cn } from '$lib/utils';

  let {
    value = 0,
    max = 100,
    color = '',
    status = 'auto',
    class: className = ''
  }: {
    value: number;
    max?: number;
    color?: string;
    status?: 'auto' | 'normal' | 'warning' | 'danger';
    class?: string;
  } = $props();

  const pct = $derived(max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0);
  const rawPct = $derived(max > 0 ? (value / max) * 100 : 0);

  const barClass = $derived.by(() => {
    if (color) return '';
    if (status === 'danger' || (status === 'auto' && rawPct > 100)) return 'bg-destructive';
    if (status === 'warning' || (status === 'auto' && rawPct >= 80)) return 'bg-amber-500';
    return 'bg-primary';
  });
</script>

<div
  role="progressbar"
  aria-valuenow={Math.round(rawPct)}
  aria-valuemin={0}
  aria-valuemax={100}
  class={cn('h-2.5 w-full overflow-hidden rounded-full bg-secondary', className)}
>
  <div
    class={cn('h-full rounded-full transition-all duration-300', barClass)}
    style:width={`${pct}%`}
    style:background-color={color || undefined}
  ></div>
</div>
