import { Component, ChangeDetectorRef, EventEmitter, Input, Output, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DatePipe } from '@angular/common';
import { type Branch, type Till, money } from './model';
import { categories } from './operations-model';
import { creditAmount } from './credit-model';
import {
  cashProof,
  cleanPieces,
  countPieces,
  denominations,
  moneyKinds,
  type CashKind,
  type CashReport,
  type CashCut,
  type CashMove,
  type Pieces,
  type Proof,
} from './counter-model';
import { type RegisterSync, remoteId } from './pos-sync';

export type CashRequest =
  | { action: CashKind; concept: string; amount: number; category?: string }
  | { action: 'count'; pieces: Pieces; firstId?: number };
@Component({
  selector: 'pt-cash-form',
  imports: [FormsModule],
  styleUrl: './counter.css',
  templateUrl: './cash-form.html',
})
export class CashForm {
  @Input({ required: true }) shop!: Branch;
  @Input({ required: true }) till!: Till;
  @Input() pos?: RegisterSync;
  @Input() finance = false;
  @Input() count = false;
  @Output() confirmCash = new EventEmitter<CashRequest>();
  private cd = inject(ChangeDetectorRef);
  categories = categories;
  denominations = denominations;
  money = money;
  concept = '';
  value: number | null = null;
  category = 'Otros';
  kind: CashKind = 'in';
  pieces: Pieces = {};
  firstId?: number;
  loading = false;
  problem = '';
  pending = false;
  empty = false;
  get amount() {
    if (!this.count) return creditAmount(this.value);
    try {
      return countPieces(this.pieces);
    } catch {
      return -1;
    }
  }
  async ngOnInit() {
    if (!this.pos) return;
    this.loading = true;
    try {
      const data = await this.pos.call('cash-list', { box: this.till.name }, remoteId(this.shop));
      this.firstId = data.firstId ?? undefined;
      this.pending = !!(data.pendingFirst && !this.firstId) || !!(this.firstId && !this.count);
    } catch {
      this.problem = 'No se pudo revisar el turno. Actualiza la caja antes de continuar.';
    } finally {
      this.loading = false;
      this.cd.markForCheck();
    }
  }
  submit() {
    if (this.loading || this.pending || this.problem || this.amount < 0) return;
    if (this.count) {
      if (!this.amount && !this.empty) return;
      this.confirmCash.emit({
        action: 'count',
        pieces: cleanPieces(this.pieces),
        ...(this.firstId ? { firstId: this.firstId } : {}),
      });
    } else if (this.amount && this.concept.trim() && (this.kind !== 'expense' || this.finance)) {
      this.confirmCash.emit({
        action: this.kind,
        amount: this.amount,
        concept: this.concept.trim(),
        ...(this.kind === 'expense' ? { category: this.category } : {}),
      });
    }
  }
}

@Component({
  selector: 'pt-cash-history',
  imports: [FormsModule, DatePipe],
  styleUrl: './counter.css',
  templateUrl: './cash-history.html',
})
export class CashHistory {
  @Input() selectedCut?:{name:string;date:string;id:number};
  @Input({ required: true }) shop!: Branch;
  @Input({ required: true }) branches!: Branch[];
  @Input({ required: true }) pos!: RegisterSync;
  @Input() revision = 0;
  @Output() proof = new EventEmitter<Proof>();
  @Output() collect = new EventEmitter<void>();
  private cd = inject(ChangeDetectorRef);
  private seq = 0;
  private home = '';
  id = remoteId;
  branch = '';
  box = '';
  actor = '';
  age = '';
  from = '';
  to = '';
  loading = false;
  problem = '';
  actors: CashReport['actors'] = [];
  data?: CashReport;
  money = money;
  labels = moneyKinds;
  get selected() {
    return this.branches.find((b) => this.id(b) === this.branch) ?? this.shop;
  }
  get owner() {
    return this.pos.scope?.role === 'owner';
  }
  ngOnChanges() {
    if (!this.pos || !this.shop) return;
    if (this.home !== this.id(this.shop)) {
      this.home = this.branch = this.id(this.shop);
      this.actor = this.age = '';
      this.box=this.selectedCut?.name??'';
      this.from=this.to=this.selectedCut?.date??'';
    }
    void this.load();
  }
  ngOnDestroy() {
    this.seq++;
  }
  receipt(record: CashCut | CashMove) {
    this.proof.emit(cashProof(this.selected.name, record));
  }
  async load() {
    const seq = ++this.seq;
    this.problem = '';
    this.data = undefined;
    this.loading = true;
    try {
      if (this.from && this.to && this.to < this.from)
        throw Error('Elige una fecha final igual o posterior al inicio.');
      const data = await this.pos.call(
        'cash-list',
        {
          ...(this.from ? { from: this.from } : {}),
          ...(this.to ? { to: this.to } : {}),
          ...(this.box ? { box: this.box } : {}),
          ...(this.owner && this.actor ? { actor: this.actor } : {}),
          ...(this.owner && this.age ? { age: this.age } : {}),
        },
        this.branch,
      );
      if (seq !== this.seq) return;
      if (!Array.isArray(data.movements) || !Array.isArray(data.cuts))
        throw Error('Revisa la conexión.');
      this.data = data;
      this.actors = data.actors ?? [];
      if(this.selectedCut){
        const cut=data.cuts.find((c:CashCut)=>c.id===this.selectedCut!.id);
        this.selectedCut=undefined;
        if(cut)this.receipt(cut);
      }
      this.from ||= data.today;
      this.to ||= data.today;
    } catch (e) {
      if (seq === this.seq)
        this.problem =
          e instanceof Error && !(e instanceof TypeError)
            ? e.message
            : 'Conéctate para consultar los cierres.';
    } finally {
      if (seq === this.seq) {
        this.loading = false;
        this.cd.markForCheck();
      }
    }
  }
}
