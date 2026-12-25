import { Component, Input } from '@angular/core';

@Component({
  selector: 'pt-icon',
  template:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><use [attr.href]="url"/></svg>',
  styles: [':host,svg{display:block;width:1em;height:1em;flex:none}'],
})
export class Icon {
  @Input({ required: true }) name = '';
  get url() {
    return 'icons.svg#' + this.name;
  }
}
