<script lang="ts">
  import {
    DEFAULT_CURRENCY,
    formatCents,
    type TransactionDraft,
    type TransactionType
  } from '@fin4ncy/shared';
  import {
    AlertTriangle,
    ArrowLeftRight,
    Camera,
    Check,
    FileText,
    Loader2,
    Mic,
    MicOff,
    PencilLine,
    Receipt,
    Sparkles,
    Square,
    TrendingDown,
    TrendingUp,
    WifiOff
  } from 'lucide-svelte';
  import type { ImportJob } from '$lib/api/types';
  import { app } from '$lib/stores/app.svelte';
  import { outbox } from '$lib/stores/outbox.svelte';
  import { toast } from '$lib/stores/toast.svelte';
  import { cn, formatLocalDate, parseDigitsToCents, toDateKey } from '$lib/utils';
  import { compressImageToWebp, type CompressedReceiptResult } from '$lib/utils/image';
  import DrawerModal from './ui/DrawerModal.svelte';
  import Button from './ui/Button.svelte';
  import Input from './ui/Input.svelte';
  import Label from './ui/Label.svelte';
  import Badge from './ui/Badge.svelte';

  type QuickAddTab = 'ai_text' | 'voice' | 'receipt' | 'manual';

  let activeTab = $state<QuickAddTab>('ai_text');

  // Shared / Manual state
  let type = $state<TransactionType>('expense');
  let rawDigits = $state('');
  let description = $state('');
  let accountId = $state('');
  let destinationAccountId = $state('');
  let selectedCategoryId = $state<string>('');
  let dateValue = $state(formatLocalDate());
  let submitting = $state(false);

  // IA Texto state
  let nlText = $state('');
  let parsingText = $state(false);
  let textDraft = $state<TransactionDraft | null>(null);
  let draftAccountId = $state('');
  let draftCategoryId = $state('');
  let draftAmountDigits = $state('');
  let draftError = $state('');

  // Voz (MediaRecorder) state
  let recording = $state(false);
  let recordingSeconds = $state(0);
  let parsingVoice = $state(false);
  let voiceError = $state('');
  let voiceDraft = $state<TransactionDraft | null>(null);
  let mediaRecorder: MediaRecorder | null = null;
  let mediaStream: MediaStream | null = null;
  let audioChunks: Blob[] = [];
  let recordTimer: ReturnType<typeof setInterval> | null = null;
  let recordingCancelled = false;

  // Recibo (OCR) state
  let receiptPreviewUrl = $state<string | null>(null);
  let compressionInfo = $state<CompressedReceiptResult | null>(null);
  let receiptStage = $state<
    'idle' | 'compressing' | 'pending' | 'processing' | 'ready_for_review' | 'failed'
  >('idle');
  let receiptJob = $state<ImportJob | null>(null);
  let receiptDrafts = $state<TransactionDraft[]>([]);
  let receiptError = $state('');
  let confirmingReceipt = $state(false);

  const amountCents = $derived(parseDigitsToCents(rawDigits));
  const formattedPreview = $derived(formatCents(amountCents, DEFAULT_CURRENCY));

  const autoSuggestion = $derived(
    type !== 'transfer' && !selectedCategoryId ? app.suggestCategoryLocally(description) : null
  );

  const availableCategories = $derived(
    app.categories.filter((c) => (type === 'income' ? c.kind === 'income' : c.kind === 'expense'))
  );

  const nlExamples = [
    'Gastei 89,90 na Drogasil hoje',
    'Almoço 45,50 no cartão ontem',
    'Uber 28,40 para o aeroporto',
    'Recebi 1200 de freela no pix'
  ] as const;

  const tabs: Array<{ id: QuickAddTab; label: string; icon: typeof Sparkles }> = [
    { id: 'ai_text', label: 'IA Texto', icon: Sparkles },
    { id: 'voice', label: 'Voz', icon: Mic },
    { id: 'receipt', label: 'Recibo', icon: Receipt },
    { id: 'manual', label: 'Manual', icon: PencilLine }
  ];

  $effect(() => {
    if (app.quickAddOpen && !accountId && app.accounts.length > 0) {
      accountId = app.accounts[0]!.id;
      if (app.accounts.length > 1) {
        destinationAccountId = app.accounts[1]!.id;
      }
    }
  });

  // Cleanup camera preview URL and active recording if drawer closes
  $effect(() => {
    if (!app.quickAddOpen) {
      stopMediaTracks();
      if (receiptPreviewUrl) {
        URL.revokeObjectURL(receiptPreviewUrl);
        receiptPreviewUrl = null;
      }
    }
  });

  function formatKb(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    return `${Math.round(bytes / 1024)} KB`;
  }

  function formatDuration(sec: number): string {
    const mins = Math.floor(sec / 60);
    const rem = sec % 60;
    return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }

  function isUncertain(draft: TransactionDraft, field: string): boolean {
    return draft.uncertain_fields.includes(field);
  }

  function syncDraftControls(draft: TransactionDraft) {
    draftAccountId = draft.account_id ?? accountId ?? app.accounts[0]?.id ?? '';
    draftCategoryId = draft.category_id ?? '';
    draftAmountDigits = draft.amount_cents > 0 ? String(draft.amount_cents) : '';
  }

  function resetAll() {
    rawDigits = '';
    description = '';
    selectedCategoryId = '';
    dateValue = formatLocalDate();
    type = 'expense';

    nlText = '';
    textDraft = null;
    draftError = '';

    voiceDraft = null;
    voiceError = '';
    recordingSeconds = 0;

    receiptStage = 'idle';
    receiptJob = null;
    receiptDrafts = [];
    receiptError = '';
    compressionInfo = null;
    if (receiptPreviewUrl) {
      URL.revokeObjectURL(receiptPreviewUrl);
      receiptPreviewUrl = null;
    }
  }

  function loadDraftIntoManual(draft: TransactionDraft) {
    type = draft.type;
    rawDigits = draft.amount_cents > 0 ? String(draft.amount_cents) : '';
    description = draft.description;
    accountId = draft.account_id ?? accountId ?? app.accounts[0]?.id ?? '';
    selectedCategoryId = draft.category_id ?? '';
    dateValue = draft.occurred_at ? toDateKey(draft.occurred_at) : formatLocalDate();
    activeTab = 'manual';
  }

  // ---- IA Texto ----
  async function handleParseText(e?: SubmitEvent) {
    e?.preventDefault();
    const cleaned = nlText.trim();
    if (!cleaned) return;

    parsingText = true;
    draftError = '';
    try {
      const parsed = await app.parseNaturalText(cleaned, accountId || null);
      textDraft = parsed;
      syncDraftControls(parsed);
    } catch (err) {
      draftError = err instanceof Error ? err.message : 'Não foi possível interpretar o texto.';
    } finally {
      parsingText = false;
    }
  }

  async function confirmDraft(draft: TransactionDraft) {
    const finalAmountCents =
      parseDigitsToCents(draftAmountDigits) > 0
        ? parseDigitsToCents(draftAmountDigits)
        : draft.amount_cents;
    const finalAccountId = draftAccountId || draft.account_id || accountId || app.accounts[0]?.id || '';

    if (finalAmountCents <= 0) {
      toast.error('Informe um valor válido', 'O valor do lançamento precisa ser maior que zero.');
      return;
    }
    if (!finalAccountId) {
      toast.error('Selecione uma conta', 'Escolha a conta ou cartão para este lançamento.');
      return;
    }

    submitting = true;
    try {
      await app.createTransaction({
        account_id: finalAccountId,
        category_id: draft.type === 'transfer' ? null : draftCategoryId || draft.category_id || null,
        type: draft.type,
        amount_cents: finalAmountCents,
        currency: draft.currency || DEFAULT_CURRENCY,
        description: draft.description,
        merchant_name: draft.merchant_name ?? null,
        occurred_at: draft.occurred_at || new Date().toISOString()
      });
      resetAll();
      app.quickAddOpen = false;
    } finally {
      submitting = false;
    }
  }

  // ---- Voz (MediaRecorder) ----
  function stopMediaTracks() {
    recordingCancelled = true;
    if (recordTimer) {
      clearInterval(recordTimer);
      recordTimer = null;
    }
    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
      try {
        mediaRecorder.stop();
      } catch {
        // ignore stop error
      }
    }
    mediaRecorder = null;
    audioChunks = [];
    if (mediaStream) {
      for (const track of mediaStream.getTracks()) {
        track.stop();
      }
      mediaStream = null;
    }
    recording = false;
  }

  async function startVoiceRecording() {
    voiceError = '';
    voiceDraft = null;
    recordingCancelled = false;

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      voiceError =
        'Seu navegador não suporta gravação de áudio neste ambiente. Use IA Texto ou simule no Modo Demo.';
      return;
    }

    try {
      mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
          ? 'audio/webm'
          : '';
      mediaRecorder = mimeType
        ? new MediaRecorder(mediaStream, { mimeType })
        : new MediaRecorder(mediaStream);
      audioChunks = [];
      recordingSeconds = 0;

      mediaRecorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) audioChunks.push(ev.data);
      };

      mediaRecorder.onstop = async () => {
        if (recordingCancelled) {
          audioChunks = [];
          if (mediaStream) {
            for (const track of mediaStream.getTracks()) track.stop();
            mediaStream = null;
          }
          return;
        }
        const blob = new Blob(audioChunks, {
          type: mediaRecorder?.mimeType || 'audio/webm'
        });
        if (mediaStream) {
          for (const track of mediaStream.getTracks()) track.stop();
          mediaStream = null;
        }
        if (blob.size === 0) {
          voiceError = 'Nenhum áudio capturado. Tente segurar ou gravar por 1-2 segundos.';
          return;
        }
        await processVoiceBlob(blob);
      };

      mediaRecorder.start();
      recording = true;
      recordTimer = setInterval(() => {
        recordingSeconds += 1;
        if (recordingSeconds >= 45) {
          stopVoiceRecording();
        }
      }, 1000);
    } catch {
      voiceError =
        'Permissão de microfone negada ou microfone indisponível. Você pode digitar em IA Texto ou simular no Modo Demo.';
      stopMediaTracks();
    }
  }

  function stopVoiceRecording() {
    if (recordTimer) {
      clearInterval(recordTimer);
      recordTimer = null;
    }
    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
      mediaRecorder.stop();
    }
    recording = false;
  }

  async function processVoiceBlob(blob: Blob) {
    parsingVoice = true;
    voiceError = '';
    try {
      const parsed = await app.parseVoiceAudio(blob, accountId || null);
      voiceDraft = parsed;
      syncDraftControls(parsed);
    } catch (err) {
      voiceError =
        err instanceof Error
          ? err.message
          : 'Não foi possível transcrever o áudio. Tente novamente ou use IA Texto.';
    } finally {
      parsingVoice = false;
    }
  }

  async function simulateDemoVoice() {
    const fakeBlob = new Blob(['demo-voice'], { type: 'audio/webm' });
    await processVoiceBlob(fakeBlob);
  }

  // ---- Recibo (Camera/File + WebP Compression + OCR Poll) ----
  async function handleReceiptFileChange(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;

    receiptError = '';
    receiptJob = null;
    receiptDrafts = [];
    compressionInfo = null;

    if (receiptPreviewUrl) {
      URL.revokeObjectURL(receiptPreviewUrl);
    }
    receiptPreviewUrl = URL.createObjectURL(file);

    receiptStage = 'compressing';
    try {
      const compressed = await compressImageToWebp(file, { maxDimension: 1600, quality: 0.82 });
      compressionInfo = compressed;

      const filename =
        compressed.mimeType === 'image/webp'
          ? file.name.replace(/\.[^.]+$/, '') + '.webp'
          : file.name;

      receiptStage = 'pending';
      const job = await app.uploadAndPollReceipt(compressed.blob, filename, (status) => {
        if (status === 'pending' || status === 'processing' || status === 'ready_for_review' || status === 'failed') {
          receiptStage = status;
        }
      });

      receiptJob = job;
      if (job.status === 'failed') {
        receiptError = job.error_message || 'Falha ao extrair dados do recibo.';
        receiptStage = 'failed';
        return;
      }

      const drafts = job.extracted_drafts ?? [];
      receiptDrafts = drafts;
      if (drafts[0]) {
        syncDraftControls(drafts[0]);
      }
      receiptStage = 'ready_for_review';
    } catch (err) {
      receiptStage = 'failed';
      receiptError =
        err instanceof Error
          ? err.message
          : 'Não foi possível processar o recibo. Verifique sua conexão.';
    } finally {
      input.value = '';
    }
  }

  async function simulateDemoReceipt() {
    receiptError = '';
    receiptStage = 'processing';
    try {
      const fakeBlob = new Blob(['demo-receipt'], { type: 'image/webp' });
      const job = await app.uploadAndPollReceipt(fakeBlob, 'cupom-fiscal-demo.webp', (status) => {
        if (status === 'pending' || status === 'processing' || status === 'ready_for_review' || status === 'failed') {
          receiptStage = status;
        }
      });
      receiptJob = job;
      receiptDrafts = job.extracted_drafts ?? [];
      if (receiptDrafts[0]) syncDraftControls(receiptDrafts[0]);
      receiptStage = 'ready_for_review';
    } catch (err) {
      receiptStage = 'failed';
      receiptError = err instanceof Error ? err.message : 'Erro ao simular recibo.';
    }
  }

  async function handleConfirmReceipt() {
    if (!receiptJob || receiptDrafts.length === 0) return;

    const targetAccountId = draftAccountId || accountId || app.accounts[0]?.id || '';
    const updatedDrafts = receiptDrafts.map((d, idx) =>
      idx === 0
        ? {
            ...d,
            account_id: targetAccountId || d.account_id,
            category_id: draftCategoryId || d.category_id,
            amount_cents:
              parseDigitsToCents(draftAmountDigits) > 0
                ? parseDigitsToCents(draftAmountDigits)
                : d.amount_cents
          }
        : d
    );

    confirmingReceipt = true;
    try {
      if (!app.isDemoMode && !outbox.isOnline) {
        for (const d of updatedDrafts) {
          await app.createTransaction({
            account_id: targetAccountId || d.account_id || app.accounts[0]?.id || '',
            category_id: d.category_id ?? null,
            type: d.type,
            amount_cents: d.amount_cents,
            currency: d.currency || DEFAULT_CURRENCY,
            description: d.description,
            merchant_name: d.merchant_name ?? null,
            occurred_at: d.occurred_at || new Date().toISOString()
          });
        }
      } else {
        await app.confirmReceiptImport(receiptJob.id, updatedDrafts, targetAccountId || null);
      }
      resetAll();
      app.quickAddOpen = false;
    } finally {
      confirmingReceipt = false;
    }
  }

  // ---- Manual submit ----
  async function handleManualSubmit(e: SubmitEvent) {
    e.preventDefault();
    if (amountCents <= 0 || !description.trim() || !accountId) return;

    submitting = true;
    try {
      await app.createTransaction({
        account_id: accountId,
        destination_account_id: type === 'transfer' ? destinationAccountId : null,
        category_id: type === 'transfer' ? null : selectedCategoryId || null,
        type,
        amount_cents: amountCents,
        currency: DEFAULT_CURRENCY,
        description: description.trim(),
        occurred_at: new Date(`${dateValue}T12:00:00`).toISOString()
      });
      resetAll();
      app.quickAddOpen = false;
    } finally {
      submitting = false;
    }
  }
</script>

{#snippet draftPreviewCard(draft: TransactionDraft, onConfirm: () => void, confirmLabel: string, busy: boolean)}
  {@const confidencePct = Math.round((draft.overall_confidence ?? 0) * 100)}
  {@const lowConfidence = confidencePct < 85 || draft.uncertain_fields.length > 0}
  {@const parsedAmount = parseDigitsToCents(draftAmountDigits) > 0 ? parseDigitsToCents(draftAmountDigits) : draft.amount_cents}
  {@const draftCats = app.categories.filter((c) => (draft.type === 'income' ? c.kind === 'income' : c.kind === 'expense'))}

  <div class="space-y-3 rounded-2xl border border-border bg-secondary/35 p-4">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex items-center gap-1.5">
        <Badge variant={lowConfidence ? 'review' : 'ai'}>
          <Sparkles class="h-3 w-3" />
          Confiança {confidencePct}%
        </Badge>
        <Badge variant={draft.type === 'income' ? 'income' : draft.type === 'expense' ? 'expense' : 'secondary'}>
          {draft.type === 'income' ? 'Receita' : draft.type === 'transfer' ? 'Transferência' : 'Despesa'}
        </Badge>
      </div>
      <button
        type="button"
        onclick={() => loadDraftIntoManual(draft)}
        class="text-xs font-medium text-primary hover:underline cursor-pointer"
      >
        Editar no Manual
      </button>
    </div>

    {#if draft.uncertain_fields.length > 0}
      <div class="flex items-start gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
        <AlertTriangle class="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span>
          Revise os campos destacados antes de confirmar ({draft.uncertain_fields.join(', ')}).
        </span>
      </div>
    {/if}

    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <!-- Valor -->
      <div
        class={cn(
          'rounded-xl border p-2.5',
          isUncertain(draft, 'amount_cents')
            ? 'border-amber-500/60 bg-amber-500/10 ring-1 ring-amber-500/30'
            : 'border-border/70 bg-background/70'
        )}
      >
        <label for="draft-amount" class="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
          <span>Valor</span>
          {#if isUncertain(draft, 'amount_cents')}
            <span class="text-amber-600 dark:text-amber-400">Revisar</span>
          {/if}
        </label>
        <input
          id="draft-amount"
          type="text"
          inputmode="numeric"
          value={parsedAmount > 0 ? formatCents(parsedAmount, draft.currency || DEFAULT_CURRENCY) : ''}
          placeholder="R$ 0,00"
          oninput={(e) => {
            draftAmountDigits = (e.currentTarget as HTMLInputElement).value.replace(/\D/g, '');
          }}
          class="mt-1 w-full bg-transparent text-lg font-bold tabular-nums outline-none"
        />
      </div>

      <!-- Descrição -->
      <div
        class={cn(
          'rounded-xl border p-2.5',
          isUncertain(draft, 'description')
            ? 'border-amber-500/60 bg-amber-500/10 ring-1 ring-amber-500/30'
            : 'border-border/70 bg-background/70'
        )}
      >
        <p class="text-[11px] font-medium text-muted-foreground">Descrição</p>
        <p class="mt-1 truncate text-sm font-semibold text-foreground">{draft.description}</p>
        {#if draft.occurred_at}
          <p class="text-[11px] text-muted-foreground">
            {new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' }).format(
              new Date(draft.occurred_at)
            )}
          </p>
        {/if}
      </div>
    </div>

    <div class="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
      <!-- Categoria sugerida -->
      {#if draft.type !== 'transfer'}
        <div
          class={cn(
            'space-y-1 rounded-xl border p-2.5',
            isUncertain(draft, 'category_id')
              ? 'border-amber-500/60 bg-amber-500/10 ring-1 ring-amber-500/30'
              : 'border-border/70 bg-background/70'
          )}
        >
          <label for="draft-category" class="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
            <span>Categoria sugerida</span>
            {#if isUncertain(draft, 'category_id')}
              <span class="text-amber-600 dark:text-amber-400">Incerto</span>
            {/if}
          </label>
          <select
            id="draft-category"
            bind:value={draftCategoryId}
            class="w-full rounded-lg bg-transparent text-xs font-medium text-foreground outline-none"
          >
            <option value="">Sem categoria (revisar depois)</option>
            {#each draftCats as cat (cat.id)}
              <option value={cat.id}>
                {cat.level === 2 ? `↳ ${app.getCategoryLabel(cat.id)}` : cat.name}
              </option>
            {/each}
          </select>
        </div>
      {/if}

      <!-- Conta -->
      <div
        class={cn(
          'space-y-1 rounded-xl border p-2.5',
          isUncertain(draft, 'account_id')
            ? 'border-amber-500/60 bg-amber-500/10 ring-1 ring-amber-500/30'
            : 'border-border/70 bg-background/70'
        )}
      >
        <label for="draft-account" class="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
          <span>Conta / Cartão</span>
          {#if isUncertain(draft, 'account_id')}
            <span class="text-amber-600 dark:text-amber-400">Escolher</span>
          {/if}
        </label>
        <select
          id="draft-account"
          bind:value={draftAccountId}
          class="w-full rounded-lg bg-transparent text-xs font-medium text-foreground outline-none"
        >
          {#each app.accounts as acc (acc.id)}
            <option value={acc.id}>{acc.name}</option>
          {/each}
        </select>
      </div>
    </div>

    <Button
      type="button"
      size="lg"
      class="w-full"
      disabled={busy || parsedAmount <= 0}
      onclick={onConfirm}
    >
      {#if busy}
        <Loader2 class="h-4 w-4 animate-spin" />
        Salvando...
      {:else}
        <Check class="h-4 w-4" />
        {confirmLabel}
      {/if}
    </Button>
  </div>
{/snippet}

<DrawerModal
  bind:open={app.quickAddOpen}
  title="Novo lançamento"
  description="Lance em segundos por texto natural, voz, foto de recibo ou formulário manual."
>
  <div class="space-y-4">
    <!-- Offline notice -->
    {#if !outbox.isOnline}
      <div
        class="flex items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300"
      >
        <WifiOff class="h-4 w-4 shrink-0" />
        <span>Modo offline: lançamentos serão salvos na fila local e sincronizados ao reconectar.</span>
      </div>
    {/if}

    <!-- Mobile-first Multimodal Tabs -->
    <div role="tablist" aria-label="Modo de entrada" class="grid grid-cols-4 gap-1 rounded-2xl bg-secondary p-1">
      {#each tabs as tab (tab.id)}
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === tab.id}
          onclick={() => (activeTab = tab.id)}
          class={cn(
            'flex min-h-10 flex-col items-center justify-center gap-0.5 rounded-xl px-1.5 py-1.5 text-[11px] font-semibold transition-all cursor-pointer sm:flex-row sm:gap-1.5 sm:text-xs',
            activeTab === tab.id
              ? 'bg-card text-primary shadow-xs'
              : 'text-muted-foreground hover:text-foreground'
          )}
        >
          <tab.icon class="h-3.5 w-3.5 shrink-0" />
          <span class="truncate">{tab.label}</span>
        </button>
      {/each}
    </div>

    <!-- TAB 1: IA TEXTO -->
    {#if activeTab === 'ai_text'}
      <form onsubmit={handleParseText} class="space-y-3">
        <div class="space-y-1.5">
          <Label for="nl-input">Descreva o lançamento em português</Label>
          <textarea
            id="nl-input"
            rows="3"
            bind:value={nlText}
            placeholder="Ex.: Gastei 89,90 na Drogasil hoje no cartão de crédito"
            class="w-full resize-none rounded-xl border border-input bg-background px-3.5 py-2.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
          ></textarea>
        </div>

        <div class="flex flex-wrap gap-1.5">
          {#each nlExamples as ex (ex)}
            <button
              type="button"
              onclick={() => {
                nlText = ex;
                void handleParseText();
              }}
              class="rounded-full border border-border bg-secondary/50 px-2.5 py-1 text-[11px] text-muted-foreground transition hover:border-primary/40 hover:text-foreground cursor-pointer"
            >
              {ex}
            </button>
          {/each}
        </div>

        <Button type="submit" class="w-full" disabled={parsingText || !nlText.trim()}>
          {#if parsingText}
            <Loader2 class="h-4 w-4 animate-spin" />
            Interpretando com IA...
          {:else}
            <Sparkles class="h-4 w-4" />
            Interpretar lançamento
          {/if}
        </Button>

        {#if draftError}
          <p class="rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {draftError}
          </p>
        {/if}

        {#if textDraft}
          {@render draftPreviewCard(
            textDraft,
            () => confirmDraft(textDraft!),
            'Confirmar em 1 toque',
            submitting
          )}
        {/if}
      </form>

    <!-- TAB 2: VOZ -->
    {:else if activeTab === 'voice'}
      <div class="space-y-4">
        <div class="flex flex-col items-center justify-center rounded-2xl border border-border bg-secondary/35 px-4 py-6 text-center">
          <button
            type="button"
            onclick={() => (recording ? stopVoiceRecording() : startVoiceRecording())}
            disabled={parsingVoice}
            aria-label={recording ? 'Parar gravação' : 'Iniciar gravação de voz'}
            class={cn(
              'flex h-20 w-20 items-center justify-center rounded-full text-white shadow-lg transition-all cursor-pointer disabled:opacity-60',
              recording
                ? 'bg-rose-600 ring-8 ring-rose-500/25 animate-pulse'
                : 'bg-primary hover:bg-primary/90 active:scale-95'
            )}
          >
            {#if parsingVoice}
              <Loader2 class="h-8 w-8 animate-spin" />
            {:else if recording}
              <Square class="h-7 w-7 fill-current" />
            {:else}
              <Mic class="h-8 w-8" />
            {/if}
          </button>

          <p class="mt-3 text-sm font-semibold">
            {#if parsingVoice}
              Transcrevendo e extraindo lançamento...
            {:else if recording}
              Gravando... {formatDuration(recordingSeconds)}
            {:else}
              Toque para falar seu gasto
            {/if}
          </p>
          <p class="mt-1 max-w-xs text-xs text-muted-foreground">
            Ex.: "Paguei sessenta e quatro e noventa na farmácia no crédito hoje"
          </p>

          {#if app.isDemoMode && !recording && !parsingVoice}
            <Button
              type="button"
              variant="outline"
              size="sm"
              class="mt-4"
              onclick={simulateDemoVoice}
            >
              <Sparkles class="h-3.5 w-3.5" />
              Simular áudio (Modo Demo)
            </Button>
          {/if}
        </div>

        {#if voiceError}
          <div class="space-y-2 rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-300">
            <div class="flex items-start gap-2">
              <MicOff class="mt-0.5 h-4 w-4 shrink-0" />
              <span>{voiceError}</span>
            </div>
            <div class="flex flex-wrap gap-2 pt-1">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onclick={() => (activeTab = 'ai_text')}
              >
                Usar IA Texto
              </Button>
              {#if app.isDemoMode}
                <Button type="button" variant="secondary" size="sm" onclick={simulateDemoVoice}>
                  Simular áudio Demo
                </Button>
              {/if}
            </div>
          </div>
        {/if}

        {#if voiceDraft}
          {@render draftPreviewCard(
            voiceDraft,
            () => confirmDraft(voiceDraft!),
            'Confirmar lançamento por voz',
            submitting
          )}
        {/if}
      </div>

    <!-- TAB 3: RECIBO -->
    {:else if activeTab === 'receipt'}
      <div class="space-y-4">
        <label
          for="receipt-file-input"
          class="flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed border-border bg-secondary/30 px-4 py-6 text-center transition hover:border-primary/50 hover:bg-secondary/50"
        >
          <Camera class="h-8 w-8 text-primary" />
          <span class="mt-2 text-sm font-semibold">Tirar foto ou escolher recibo / cupom</span>
          <span class="mt-1 text-xs text-muted-foreground">
            Compressão automática WebP no dispositivo antes do envio OCR
          </span>
          <input
            id="receipt-file-input"
            type="file"
            accept="image/*"
            capture="environment"
            onchange={handleReceiptFileChange}
            class="sr-only"
          />
        </label>

        {#if app.isDemoMode && receiptStage === 'idle'}
          <Button
            type="button"
            variant="outline"
            size="sm"
            class="w-full"
            onclick={simulateDemoReceipt}
          >
            <FileText class="h-4 w-4" />
            Simular cupom fiscal (Modo Demo)
          </Button>
        {/if}

        {#if receiptPreviewUrl || compressionInfo}
          <div class="flex items-center gap-3 rounded-xl border border-border bg-background/60 p-2.5">
            {#if receiptPreviewUrl}
              <img
                src={receiptPreviewUrl}
                alt="Prévia do recibo"
                class="h-14 w-14 rounded-lg object-cover border border-border"
              />
            {/if}
            <div class="min-w-0 flex-1 text-xs">
              <p class="font-semibold text-foreground truncate">
                {receiptJob?.file_name ?? 'Imagem selecionada'}
              </p>
              {#if compressionInfo}
                <p class="text-muted-foreground">
                  {formatKb(compressionInfo.originalBytes)} → {formatKb(compressionInfo.compressedBytes)}
                  ({compressionInfo.mimeType === 'image/webp' ? 'WebP' : 'Original'})
                </p>
              {/if}
            </div>
          </div>
        {/if}

        {#if receiptStage === 'compressing' || receiptStage === 'pending' || receiptStage === 'processing'}
          <div class="flex items-center gap-2.5 rounded-xl border border-indigo-500/25 bg-indigo-500/10 px-3.5 py-3 text-xs text-indigo-700 dark:text-indigo-300">
            <Loader2 class="h-4 w-4 animate-spin shrink-0" />
            <span>
              {#if receiptStage === 'compressing'}
                Comprimindo imagem para WebP...
              {:else if receiptStage === 'pending'}
                Enviando recibo para fila de OCR...
              {:else}
                Extraindo estabelecimento, itens e valor total...
              {/if}
            </span>
          </div>
        {/if}

        {#if receiptError}
          <p class="rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {receiptError}
          </p>
        {/if}

        {#if receiptStage === 'ready_for_review' && receiptDrafts.length > 0}
          {#each receiptDrafts as draft, idx (idx)}
            {@render draftPreviewCard(
              draft,
              handleConfirmReceipt,
              receiptDrafts.length > 1
                ? `Confirmar ${receiptDrafts.length} lançamentos do recibo`
                : 'Confirmar recibo',
              confirmingReceipt
            )}
          {/each}
        {/if}
      </div>

    <!-- TAB 4: MANUAL -->
    {:else}
      <form onsubmit={handleManualSubmit} class="space-y-4">
        <!-- Tipo de Transação -->
        <div class="grid grid-cols-3 gap-1.5 rounded-2xl bg-secondary p-1">
          <button
            type="button"
            onclick={() => {
              type = 'expense';
              selectedCategoryId = '';
            }}
            class={cn(
              'flex min-h-10 items-center justify-center gap-1.5 rounded-xl text-xs font-semibold transition-all cursor-pointer',
              type === 'expense'
                ? 'bg-card text-rose-600 dark:text-rose-400 shadow-xs'
                : 'text-muted-foreground'
            )}
          >
            <TrendingDown class="h-4 w-4" />
            Despesa
          </button>
          <button
            type="button"
            onclick={() => {
              type = 'income';
              selectedCategoryId = '';
            }}
            class={cn(
              'flex min-h-10 items-center justify-center gap-1.5 rounded-xl text-xs font-semibold transition-all cursor-pointer',
              type === 'income'
                ? 'bg-card text-emerald-600 dark:text-emerald-400 shadow-xs'
                : 'text-muted-foreground'
            )}
          >
            <TrendingUp class="h-4 w-4" />
            Receita
          </button>
          <button
            type="button"
            onclick={() => {
              type = 'transfer';
              selectedCategoryId = '';
            }}
            class={cn(
              'flex min-h-10 items-center justify-center gap-1.5 rounded-xl text-xs font-semibold transition-all cursor-pointer',
              type === 'transfer'
                ? 'bg-card text-sky-600 dark:text-sky-400 shadow-xs'
                : 'text-muted-foreground'
            )}
          >
            <ArrowLeftRight class="h-4 w-4" />
            Transferência
          </button>
        </div>

        <!-- Valor em centavos inteiros -->
        <div class="rounded-2xl border border-border bg-secondary/40 p-4 text-center">
          <Label for="quick-amount" class="block mb-1">Valor ({DEFAULT_CURRENCY})</Label>
          <input
            id="quick-amount"
            type="text"
            inputmode="numeric"
            autocomplete="off"
            placeholder="R$ 0,00"
            value={amountCents > 0 ? formattedPreview : ''}
            oninput={(e) => {
              rawDigits = (e.currentTarget as HTMLInputElement).value.replace(/\D/g, '');
            }}
            class="w-full bg-transparent text-center text-3xl font-bold tabular-nums tracking-tight outline-none placeholder:text-muted-foreground/50"
            required
          />
        </div>

        <!-- Descrição -->
        <div class="space-y-1.5">
          <Label for="quick-desc">Descrição / Estabelecimento</Label>
          <Input
            id="quick-desc"
            bind:value={description}
            placeholder="Ex.: Drogasil, iFood, Uber Aeroporto..."
            required
          />
          {#if autoSuggestion}
            <div class="flex items-center gap-2 pt-1">
              <Badge variant="ai">
                <Sparkles class="h-3 w-3" />
                Sugestão: {app.getCategoryLabel(autoSuggestion.categoryId)}
                ({Math.round(autoSuggestion.confidence * 100)}%)
              </Badge>
            </div>
          {/if}
        </div>

        <!-- Conta & Data -->
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div class="space-y-1.5">
            <Label for="quick-account">
              {type === 'transfer' ? 'Conta de origem' : 'Conta / Cartão'}
            </Label>
            <select
              id="quick-account"
              bind:value={accountId}
              class="flex min-h-11 w-full rounded-xl border border-input bg-background px-3 text-sm"
              required
            >
              {#each app.accounts as acc (acc.id)}
                <option value={acc.id}>{acc.name}</option>
              {/each}
            </select>
          </div>

          {#if type === 'transfer'}
            <div class="space-y-1.5">
              <Label for="quick-dest-account">Conta de destino</Label>
              <select
                id="quick-dest-account"
                bind:value={destinationAccountId}
                class="flex min-h-11 w-full rounded-xl border border-input bg-background px-3 text-sm"
                required
              >
                {#each app.accounts.filter((a) => a.id !== accountId) as acc (acc.id)}
                  <option value={acc.id}>{acc.name}</option>
                {/each}
              </select>
            </div>
          {:else}
            <div class="space-y-1.5">
              <Label for="quick-date">Data</Label>
              <Input id="quick-date" type="date" bind:value={dateValue} required />
            </div>
          {/if}
        </div>

        {#if type !== 'transfer'}
          <div class="space-y-1.5">
            <Label for="quick-category">Categoria (opcional — deixe em branco para IA)</Label>
            <select
              id="quick-category"
              bind:value={selectedCategoryId}
              class="flex min-h-11 w-full rounded-xl border border-input bg-background px-3 text-sm"
            >
              <option value="">✨ Auto-categorizar com IA / Regras</option>
              {#each availableCategories as cat (cat.id)}
                <option value={cat.id}>
                  {cat.level === 2 ? `↳ ${app.getCategoryLabel(cat.id)}` : cat.name}
                </option>
              {/each}
            </select>
          </div>
        {/if}

        <Button
          type="submit"
          size="lg"
          class="w-full"
          disabled={submitting || amountCents <= 0 || !description.trim()}
        >
          {submitting ? 'Salvando...' : !outbox.isOnline ? 'Salvar na fila offline' : 'Salvar lançamento'}
        </Button>
      </form>
    {/if}
  </div>
</DrawerModal>
