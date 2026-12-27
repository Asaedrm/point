import { defineConfig } from 'astro/config';
export default defineConfig({
  site: 'https://cobrario.com',
  output: 'static',
  build: { inlineStylesheets: 'always' },
});
