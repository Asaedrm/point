import { Component, Input, Output, EventEmitter, ChangeDetectorRef, inject } from '@angular/core';
import { exceedsPosBytes } from './ticket-limits';
import { DatePipe } from '@angular/common';
import { type Branch, money } from './model';
import { displayQty } from './units';
import { remoteId, type RegisterSync } from './pos-sync';
import {
  parseCatalog,
  template,
  type CatalogError,
  type CatalogRow,
  type CatalogBatch,
} from './counter-catalog';

@Component({
  selector: 'pt-catalog-loader',
  imports: [DatePipe],
  templateUrl: './catalog-loader.html',
  styleUrl: './counter.css',
})
export class CatalogLoader {
  @Input({ required: true }) shop!: Branch;
  @Input() pos?: RegisterSync;
  @Input() finance = false;
  @Input() batches: CatalogBatch[] = [];
  @Input() blocked = '';
  @Output() saveBatch = new EventEmitter<
    { action: 'import'; rows: CatalogRow[] } | { action: 'undo'; id: number }
  >();
  rows: CatalogRow[] = [];
  errors: CatalogError[] = [];
  problem = '';
  checked = false;
  busy = false;
  undo = 0;
  limit = 20;
  money = money;
  display = displayQty;
  private cd = inject(ChangeDetectorRef);
  private alive = true;
  ngOnDestroy() {
    this.alive = false;
  }
  download() {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([template(this.finance)], { type: 'text/csv;charset=utf-8' }));
    a.download = 'catalogo-cobrario.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  }
  async read(file?: File) {
    if (!file || this.busy) return;
    this.problem = '';
    this.checked = false;
    this.errors = [];
    this.rows = [];
    this.busy = true;
    this.undo = 0;
    this.limit = 20;
    try {
      if (file.size > 1024 * 1024) throw Error('Usa un CSV de hasta 1 MB.');
      const { rows, errors } = parseCatalog(await file.text(), this.shop.products, this.finance);
      if (!this.alive) return;
      this.rows = rows;
      this.errors = errors;
      if (errors.length) return;
      if (this.pos) {
        if (exceedsPosBytes({ rows, action: 'import', requestId: '0'.repeat(32) }))
          throw Error(
            'La selección supera 256 KB. Divide el archivo en dos lotes con la misma cabecera.',
          );
        const result = await this.pos.call('counter-list', { rows }, remoteId(this.shop));
        if (!Array.isArray(result.errors)) throw Error('No se pudo verificar el catálogo.');
        this.errors = result.errors;
        if (result.valid !== true || result.count !== rows.length || result.errors.length) {
          if (!this.errors.length) this.problem = 'Revisa el archivo y vuelve a intentar.';
          return;
        }
      }
      this.checked = true;
    } catch (e) {
      this.problem =
        e instanceof Error && !(e instanceof TypeError)
          ? e.message
          : 'No se pudo leer o verificar el archivo. Vuelve a elegirlo.';
    } finally {
      this.busy = false;
      if (this.alive) this.cd.markForCheck();
    }
  }
}
