import { bootstrapApplication } from '@angular/platform-browser';
import { release } from '../../src/connection';
import { Owner } from './owner';

if (release || location.port === '4304') bootstrapApplication(Owner).catch(console.error);
else import('./admin').then(({ Admin }) => bootstrapApplication(Admin)).catch(console.error);
