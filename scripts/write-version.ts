// Coolify passes the deployed revision as SOURCE_COMMIT. Local builds need no Git metadata.
const app = Bun.argv[2];
if (!['point', 'wallet'].includes(app)) throw new Error('Aplicación desconocida');
const sha = process.env.SOURCE_COMMIT || process.env.GITHUB_SHA;
if (sha && /^[0-9a-f]{40}$/.test(sha)) {
  await Bun.write('dist/' + app + '/browser/version.txt', sha + '\n');
}
