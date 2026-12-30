import { Component, computed, input, linkedSignal, signal } from '@angular/core';
import { Icon } from '../../src/app/icon';
import { mexicoStates } from '../../src/app/mexico-states';
import { mexicoPaths } from './mexico-paths';
import { bands, type Summary } from './platform-model';

@Component({
  selector: 'point-platform-map',
  imports: [Icon],
  templateUrl: './platform-map.html',
  styleUrl: './platform-map.css',
})
export class PlatformMap {
  enabled = input.required<boolean>();
  regions = input.required<Summary['regions']>();
  protected readonly bands = bands;
  protected readonly paths = mexicoPaths;
  protected readonly states = Object.entries(mexicoStates)
    .map(([code, name]) => ({ code, name, path: mexicoPaths[code] }))
    .sort((a, b) => a.name.localeCompare(b.name, 'es-MX'));
  protected readonly areas = computed(
    () => new Map((this.enabled() ? this.regions() : []).map((r) => [r.code, r.band])),
  );
  protected readonly selected = linkedSignal({ source: this.enabled, computation: () => '' });
  protected readonly hovered = signal('');
  protected readonly current = computed(() => this.hovered() || this.selected());
  protected readonly label = computed(() => mexicoStates[this.current()]);
  protected readonly selection = computed(() => mexicoStates[this.selected()]);
}
