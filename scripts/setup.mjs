import { existsSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
const root = new URL('../', import.meta.url);
for (const name of ['.env', '.env.integration']) {
  const target = new URL(name, root);
  if (existsSync(target)) { console.log(`${name} ya existe; se conserva.`); continue; }
  const example = readFileSync(new URL(`${name}.example`, root), 'utf8');
  writeFileSync(target, example.replace(/^AMI_SECRET=$/m, `AMI_SECRET=${randomBytes(32).toString('hex')}`), { mode: 0o600 });
  chmodSync(target, 0o600);
  console.log(`${name} creado con un secreto AMI aleatorio.`);
}
