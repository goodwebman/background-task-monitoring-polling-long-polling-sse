import { neon, type NeonQueryFunction } from '@neondatabase/serverless';

/**
 * Neon-клиент поверх HTTP, а не TCP.
 *
 * У serverless-функции нет долгой жизни, в которую можно уложить пул соединений:
 * инстанс поднимается, отвечает и умирает, а classic-подключение к Postgres стоит
 * несколько round-trip'ов на TLS и стартап-пакет. HTTP-драйвер Neon шлёт запрос
 * одним POST'ом к их прокси — это дороже по накладным на сам запрос, но кратно
 * дешевле по установке соединения и не жжёт лимит подключений БД.
 *
 * Цена решения: нет транзакций между вызовами и нет `LISTEN/NOTIFY`. Первое нам
 * не нужно (все операции однострочные), второе — причина, по которой SSE и long
 * polling здесь опрашивают БД по таймеру, а не подписываются на неё.
 */
let cached: NeonQueryFunction<false, false> | null = null;

/** Vercel-интеграция Neon кладёт пулерную строку в `DATABASE_URL`. */
function resolveConnectionString(): string {
  const url =
    process.env['DATABASE_URL'] ??
    process.env['POSTGRES_URL'] ??
    process.env['DATABASE_URL_UNPOOLED'];

  if (!url) {
    throw new Error(
      'DATABASE_URL не задан. Локально: `vercel env pull .env.local`. ' +
        'На Vercel переменную ставит интеграция Neon из Marketplace.',
    );
  }
  return url;
}

export function getSql(): NeonQueryFunction<false, false> {
  cached ??= neon(resolveConnectionString());
  return cached;
}
