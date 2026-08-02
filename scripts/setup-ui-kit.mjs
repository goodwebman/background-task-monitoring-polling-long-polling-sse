/**
 * Готовит `vendor/ui-kit` к сборке фронта.
 *
 * UI-kit живёт в отдельном репозитории и подключён как `file:`-зависимость, а
 * `vendor/` не коммитится. Локально это разовая команда, но на Vercel сборка
 * стартует с чистого клона — значит клонировать и собирать ui-kit надо на этапе
 * install, до того как npm попытается разрешить `file:../../vendor/ui-kit`.
 *
 * Скрипт идемпотентен: повторный запуск ничего не переделывает.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const UI_KIT_DIR = join(ROOT, 'vendor', 'ui-kit');
const UI_KIT_REPO = 'https://github.com/goodwebman/UI-KIT-goodwebman.git';

function run(command, args, cwd = ROOT) {
  console.log(`$ ${command} ${args.join(' ')}`);
  const result = spawnSync(command, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });

  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} завершился с кодом ${result.status}`);
  }
}

if (!existsSync(join(UI_KIT_DIR, 'package.json'))) {
  /**
   * Каталог может существовать без исходников — и это не гипотетический случай.
   *
   * Vercel восстанавливает из build cache все `**\/node_modules`, в том числе
   * `vendor/ui-kit/node_modules`. Сами исходники ui-kit в кэш не попадают: их нет
   * в git (`vendor/` в .gitignore) и берутся они клоном. Итог — каталог есть,
   * `package.json` в нём нет, а `git clone` в непустой каталог падает с кодом 128
   * и роняет весь install.
   */
  if (existsSync(UI_KIT_DIR)) {
    console.log('$ rm -rf vendor/ui-kit  (остатки build cache без исходников)');
    rmSync(UI_KIT_DIR, { recursive: true, force: true });
  }
  run('git', ['clone', '--depth', '1', UI_KIT_REPO, UI_KIT_DIR]);
}

if (!existsSync(join(UI_KIT_DIR, 'node_modules'))) {
  // Без --ignore-scripts: сборке нужен нативный бинарник esbuild, который
  // ставится именно постинсталл-скриптом.
  run('npm', ['ci'], UI_KIT_DIR);
}

if (!existsSync(join(UI_KIT_DIR, 'dist', 'index.js'))) {
  run('npm', ['run', 'build'], UI_KIT_DIR);
}

/**
 * Зависимости ui-kit нужны только его сборке — после неё они вредны.
 *
 * В `devDependencies` ui-kit лежит react, и оставленный рядом с `dist/`
 * `node_modules/react` даёт второй экземпляр React в бандле фронта: хуки
 * ui-kit-компонентов уходят в React без активного диспетчера и приложение
 * падает на первом же `useId`. От этого же защищает `resolve.dedupe` в
 * vite.config, но чинить лучше причину, а не только симптом — заодно экономятся
 * сотни мегабайт в артефакте сборки.
 */
if (existsSync(join(UI_KIT_DIR, 'node_modules'))) {
  console.log('$ rm -rf vendor/ui-kit/node_modules');
  rmSync(join(UI_KIT_DIR, 'node_modules'), { recursive: true, force: true });
}

console.log('vendor/ui-kit готов');
