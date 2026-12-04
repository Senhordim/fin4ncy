import { generateUuidV7 } from '@fin4ncy/shared';

export type ToastVariant = 'default' | 'success' | 'error' | 'info';

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastItem {
  id: string;
  title: string;
  description?: string;
  variant: ToastVariant;
  action?: ToastAction;
}

class ToastStore {
  items = $state<ToastItem[]>([]);
  private timers = new Map<string, ReturnType<typeof setTimeout>>();

  show(params: {
    title: string;
    description?: string;
    variant?: ToastVariant;
    action?: ToastAction;
    durationMs?: number;
  }): string {
    const id = generateUuidV7();
    const item: ToastItem = {
      id,
      title: params.title,
      description: params.description,
      variant: params.variant ?? 'default',
      action: params.action
    };
    this.items = [...this.items.slice(-2), item];

    const duration = params.durationMs ?? (params.action ? 6000 : 3800);
    const timer = setTimeout(() => this.dismiss(id), duration);
    this.timers.set(id, timer);
    return id;
  }

  success(title: string, options?: { description?: string; action?: ToastAction }): string {
    return this.show({ title, variant: 'success', ...options });
  }

  error(title: string, description?: string): string {
    return this.show({ title, description, variant: 'error', durationMs: 5000 });
  }

  info(title: string, options?: { description?: string; action?: ToastAction }): string {
    return this.show({ title, variant: 'info', ...options });
  }

  dismiss(id: string): void {
    const timer = this.timers.get(id);
    if (timer) {
      clearTimeout(timer);
      this.timers.delete(id);
    }
    this.items = this.items.filter((t) => t.id !== id);
  }
}

export const toast = new ToastStore();
