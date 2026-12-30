import { runRegisterUI } from './credit-web-e2e';
for (const test of ['counter-web-ui.cjs', 'permissions-connected.cjs', 'rust-stock.cjs'] as const) {
  await runRegisterUI(test);
  if (process.exitCode) break;
}
