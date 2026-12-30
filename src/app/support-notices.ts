import { signal } from '@angular/core';

// A delayed count must never overwrite a read receipt or a new account's badge.
// Keep only the number in memory. No message, folio or session is persisted here.
export class SupportNotices {
  readonly unread = signal(0);
  private revision = 0;

  set(count: number) {
    this.revision++;
    this.unread.set(Number.isSafeInteger(count) && count > 0 ? count : 0);
  }

  async refresh(request: (path: string, body?: object) => Promise<{ unread: number }>) {
    if (document.hidden || !navigator.onLine) return;
    const revision = ++this.revision;
    try {
      const result = await request('support/cases', { countOnly: true });
      if (revision === this.revision) this.set(result.unread);
    } catch {
      // A missed poll is not a read receipt. Retry on the next visible refresh.
    }
  }
}
