import { Component, Injectable, inject, signal } from '@angular/core';
import { initTheme } from './theme';

@Injectable({ providedIn: 'root' })
export class ThemePreference {
  readonly dark = signal(false);
  readonly toggle = initTheme((enabled) => this.dark.set(enabled));
}

@Component({
  selector: 'point-theme',
  template: `
    <button type="button" (click)="toggle()" [title]="label" [attr.aria-label]="label">
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        @if (dark()) {
          <circle cx="12" cy="12" r="4" />
          <path
            d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5"
          />
        } @else {
          <path d="M20.9 13.2A9 9 0 0 1 10.8 3.1a9 9 0 1 0 10.1 10.1Z" />
        }
      </svg>
    </button>
  `,
  styles: `
    :host {
      display: flex;
      flex: none;
    }
    button {
      display: grid;
      place-items: center;
      width: 38px;
      height: 38px;
      padding: 0;
      color: var(--secondary);
      border-radius: 10px;
    }
    button:hover,
    button:focus-visible {
      color: var(--blue);
      background: var(--pale);
    }
    @media (pointer: coarse) {
      button {
        height: 44px;
      }
    }
  `,
})
export class ThemeButton {
  private readonly preference = inject(ThemePreference);
  readonly dark = this.preference.dark;
  readonly toggle = this.preference.toggle;
  get label() {
    return this.dark() ? 'Usar tema claro' : 'Usar tema oscuro';
  }
}
