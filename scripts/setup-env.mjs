import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

const envFile = new URL('../.env', import.meta.url);
const template = new URL('../.env.example', import.meta.url);
const exists = existsSync(envFile);
let source = readFileSync(exists ? envFile : template, 'utf8');
const before = source;
const values = parseEnv(source);

function fill(name, value) {
  if (values[name]) return;
  const definition = new RegExp(`^${name}=.*$`, 'm');
  source = definition.test(source) ? source.replace(definition, () => `${name}=${value}`) : `${source.trimEnd()}\n${name}=${value}\n`;
  values[name] = value;
}

const currentDatabase = values.DATABASE_URL && new URL(values.DATABASE_URL);
fill('DB_PASSWORD', currentDatabase?.password ? decodeURIComponent(currentDatabase.password) : randomBytes(24).toString('hex'));
fill('DATABASE_URL', `postgresql://buffett:${encodeURIComponent(values.DB_PASSWORD)}@127.0.0.1:${values.PG_PORT || 5432}/buffett`);
fill('AUTH_SECRET', randomBytes(48).toString('hex'));
if (!exists || before !== source) writeFileSync(envFile, source, { mode: 0o600 });
console.log('本地配置已就绪。已有设置和 API Key 已保留。');
