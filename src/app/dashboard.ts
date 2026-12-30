import { displayQty } from './units';
import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { Icon } from './icon';
import { money, overview, Product, type Branch } from './model';
import { available } from './phase3';

@Component({
  selector: 'pt-dashboard',
  templateUrl: './dashboard.html',
  imports: [CommonModule, Icon],
})
export class Dashboard {
  @Input({ required: true }) data!: ReturnType<typeof overview>;
  @Input({ required: true }) low!: Product[];
  @Input({ required: true }) branch!: Branch;
  available = available;
  @Output() period = new EventEmitter<number>();
  @Output() navigate = new EventEmitter<string>();
  @Output() restock = new EventEmitter<Product>();
  money = money;
  displayQty = displayQty;
  hover = -1;
  icons = ['circle-dollar-sign', 'calendar-range', 'calendar-days', 'ticket'];
  get days() {
    return this.data.points.length;
  }
  axis(value: number) {
    return '$' + (value / 100).toLocaleString('es-MX', { maximumFractionDigits: 2 });
  }
}
