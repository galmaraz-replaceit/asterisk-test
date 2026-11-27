import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const files = ['server', 'scripts', 'public', 'test'].flatMap(dir => readdirSync(dir).filter(f => /\.(mjs|js)$/.test(f)).map(f => `${dir}/${f}`));
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { stdio: 'inherit' });
  if (result.status) process.exit(result.status);
}
console.log(`${files.length} archivos JavaScript verificados.`);
