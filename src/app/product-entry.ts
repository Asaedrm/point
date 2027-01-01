import { composeLabel, splitLabel } from './product-label';

export class ProductEntry {
  presentation = '';
  private original?: { name: string; presentation: string; literal: string };

  begin(draft: { name: string }, editing = false) {
    const parts = splitLabel(draft.name);
    this.original = editing ? { ...parts, literal: draft.name } : undefined;
    draft.name = parts.name;
    this.presentation = parts.presentation;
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
    if (this.original?.name === draft.name && this.original.presentation === this.presentation)
      return this.original.literal;
    const parts = composeLabel(draft.name, this.presentation);
    draft.name = parts.name;
    this.presentation = parts.presentation;
    return parts.value;
  }
}
