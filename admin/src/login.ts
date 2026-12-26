import { ThemeButton } from '../../src/theme-button';
import { Component, EventEmitter, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Icon } from '../../src/app/icon';

export const demoEmail = 'admin@point.mx';
const demoPassword = 'Point2026';

@Component({
  selector: 'admin-login',
  imports: [ThemeButton, FormsModule, Icon],
  templateUrl: './login.html',
  styleUrl: './login.css',
})
export class Login {
  @Output() enter = new EventEmitter<boolean>();
  readonly demoEmail = demoEmail;
  readonly demoPassword = demoPassword;
  email = demoEmail;
  password = demoPassword;
  remember = false;
  reveal = false;
  error = false;

  reset() {
    this.email = demoEmail;
    this.password = demoPassword;
    this.error = this.reveal = false;
  }

  submit() {
    this.error = this.email.trim().toLowerCase() !== demoEmail || this.password !== demoPassword;
    if (!this.error) this.enter.emit(this.remember);
  }
}
