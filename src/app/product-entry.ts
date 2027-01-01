import { composeLabel, previewLabel, productNameLimit, splitLabel } from './product-label';

type Draft = { name: string; version?: number };

export class ProductEntry {
  readonly limit = productNameLimit;
  presentation = '';
  private original?: { name: string; presentation: string; literal: string; version?: number };

  begin(draft: Draft, editing = false) {
    const parts = splitLabel(draft.name);
    this.original = editing ? { ...parts, literal: draft.name, version: draft.version } : undefined;
    draft.name = parts.name;
    this.presentation = parts.presentation;
  }

  assertCurrent(current?: Draft) {
    const before = this.original;
    if (!before || !current || current.version !== before.version || current.name !== before.literal)
      throw Error('El producto cambió. Vuelve a abrirlo y revisa el nombre antes de guardar.');
  }

  private unchanged(draft: Draft) {
    const before = this.original;
    return before && before.name === draft.name && before.presentation === this.presentation
      ? before.literal
      : undefined;
  }

  preview(draft: Draft) {
    return this.unchanged(draft) ?? previewLabel(draft.name, this.presentation);
  }

  split(draft: { name: string }) {
    try {
      const parts = composeLabel(draft.name, this.presentation);
      if (parts.name !== draft.name.trim()) {
        draft.name = parts.name;
        this.presentation = parts.presentation;
      }
    } catch {
      // Keep both inputs intact on blur. Saving reports the validation error.
    }
  }

  save(draft: { name: string }) {
    const unchanged = this.unchanged(draft);
    if (unchanged !== undefined) return unchanged;
    const parts = composeLabel(draft.name, this.presentation);
    draft.name = parts.name;
    this.presentation = parts.presentation;
    return parts.value;
  }
}
