/**
 * Прогон SQL-миграций в Neon без захода в консоль Neon.
 *
 * Строку подключения берём из окружения — её кладёт `vercel env pull .env.local`
 * (переменную ставит интеграция Neon из Vercel Marketplace). Мигрируем по
 * unpooled-строке: DDL через пулер отрабатывает, но на нём нет гарантии, что все
 * стейтменты попадут в одну сессию, а это ровно то, чего от миграции ждут.
 */
import { readdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SQL_DIR = join(ROOT, 'apps', 'server', 'sql');

/** Файл может быть уже загружен Vercel CLI — тогда просто ничего не делаем. */
async function loadEnvFile(path) {
  let raw;
  try {
    raw = await readFile(path, 'utf8');
  } catch {
    return;
  }

  for (const line of raw.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;

    const [, key, rawValue] = match;
    if (process.env[key] !== undefined) continue;

    const value = rawValue.trim().replace(/^(['"])(.*)\1$/s, '$2');
    process.env[key] = value;
  }
}

async function main() {
  await loadEnvFile(join(ROOT, '.env.local'));
  await loadEnvFile(join(ROOT, '.env'));

  const connectionString =
    process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL ?? process.env.POSTGRES_URL;

  if (!connectionString) {
    console.error(
      'Нет строки подключения. Выполни `npx vercel env pull .env.local` в корне проекта\n' +
        'после того, как подключишь Neon в Vercel → Storage.',
    );
    process.exit(1);
  }

  const { neon } = require('@neondatabase/serverless');
  const sql = neon(connectionString);

  const files = (await readdir(SQL_DIR)).filter((name) => name.endsWith('.sql')).sort();
  if (files.length === 0) {
    console.error(`В ${SQL_DIR} нет .sql файлов`);
    process.exit(1);
  }

  for (const file of files) {
    const statements = (await readFile(join(SQL_DIR, file), 'utf8'))
      // Комментарии режем до разбиения: точка с запятой внутри комментария
      // разорвала бы стейтмент пополам.
      .replace(/--.*$/gm, '')
      .split(';')
      .map((statement) => statement.trim())
      .filter(Boolean);

    for (const statement of statements) {
      await sql.query(statement);
    }
    console.log(`✔ ${file} — ${statements.length} стейтмент(ов)`);
  }

  const [{ count }] = await sql`select count(*)::int as count from jobs`;
  console.log(`Готово. Таблица jobs на месте, строк сейчас: ${count}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
