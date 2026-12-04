import { browser } from '$app/environment';

export type ThemeMode = 'light' | 'dark' | 'system';

class ThemeStore {
  mode = $state<ThemeMode>('system');
  resolved = $state<'light' | 'dark'>('light');

  init(): void {
    if (!browser) return;
    const saved = localStorage.getItem('fin4ncy:theme') as ThemeMode | null;
    this.mode = saved === 'light' || saved === 'dark' || saved === 'system' ? saved : 'system';
    this.apply();

    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', () => {
      if (this.mode === 'system') this.apply();
    });
  }

  set(next: ThemeMode): void {
    this.mode = next;
    if (browser) {
      localStorage.setItem('fin4ncy:theme', next);
      this.apply();
    }
  }

  toggle(): void {
    this.set(this.resolved === 'dark' ? 'light' : 'dark');
  }

  private apply(): void {
    if (!browser) return;
    const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    const isDark = this.mode === 'dark' || (this.mode === 'system' && prefersDark);
    this.resolved = isDark ? 'dark' : 'light';
    document.documentElement.classList.toggle('dark', isDark);
  }
}

export const theme = new ThemeStore();
