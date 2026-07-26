# Транспорты в проде: REST, GraphQL, React и Next.js

Учебный проект держит состояние в собственном хуке — так видно механику. В реальном
приложении состояние живёт в кэше слоя данных (RTK Query, TanStack Query, Apollo), и
транспорт превращается в **продюсера обновлений для этого кэша**. Дальше — как это
устроить в каждом из стеков, с оглядкой на реальные API библиотек.

Версии, по которым сверялись примеры (июль 2026):
`@reduxjs/toolkit` 2.12, `@tanstack/react-query` 5.101, `@apollo/client` 4.2,
`graphql-ws` 6.2, `graphql-sse` 2.6, `next` 16.2. Ссылки на документацию — в конце.

- [Что меняется по сравнению с учебным проектом](#что-меняется-по-сравнению-с-учебным-проектом)
- [Контур № 1: один поток на приложение](#контур--1-один-поток-на-приложение)
- [REST + RTK Query](#rest--rtk-query)
- [REST + TanStack Query](#rest--tanstack-query)
- [RTK Query против TanStack Query](#rtk-query-против-tanstack-query)
- [GraphQL + Apollo](#graphql--apollo)
- [React SPA против Next.js](#react-spa-против-nextjs)
- [Чеклист прод-готовности](#чеклист-прод-готовности)
- [Источники](#источники)

## Что меняется по сравнению с учебным проектом

| Учебный проект | Прод |
|---|---|
| состояние в хуке транспорта | состояние в кэше слоя данных, транспорт только пишет в него |
| один компонент — один поток | один поток на приложение, события разводятся по подписчикам |
| задача одна | сотни сущностей, апдейт должен попасть в нужную запись кэша |
| сервер один | N инстансов, событие обязано доехать до того, где висит клиент |
| авторизации нет | cookie/токен, продление сессии, разрыв при 401 |
| метрики в UI | метрики в мониторинг: лаг доставки, реконнекты, число открытых потоков |

Три правила, которые из этого следуют.

**1. Кэш — единственный источник правды.** Пришло событие — не рендерим его напрямую, а
кладём в кэш; UI перерисуется сам. Иначе получите два источника состояния, которые
разъезжаются: один после мутации, другой после события.

**2. Транспорт не знает про UI.** Он знает про «поток событий» и «функцию, которая
применяет событие к кэшу». Тогда его можно подменить (polling → SSE) без правок в
компонентах — ровно то, что в учебном проекте даёт единый контракт хуков.

**3. Событие — не «истина», а «намёк».** Даже с курсором и дедупом остаётся риск дыры.
Поэтому в прод-реализациях всегда есть путь «догнать состояние»: после реконнекта или
при недостижимом курсоре — инвалидация кэша и обычный запрос. Стриминг оптимизирует
типичный случай, а не отменяет способность восстановиться.

## Контур № 1: один поток на приложение

Самая частая архитектурная ошибка: `new EventSource()` внутри компонента. Десять карточек
на экране — десять соединений, и вы уже за лимитом шести на домен в HTTP/1.1 (и остальные
запросы к этому домену встали).

Правильный контур: **один поток на приложение (или на сущность с рефкаунтом), поверх него
шина подписок**.

```ts
// shared/api/event-stream.ts
type Listener<T> = (event: T) => void;

interface IStreamHandle {
  readonly subscribe: (listener: Listener<ServerEvent>) => () => void;
}

/**
 * Один EventSource на URL с подсчётом ссылок. Последний отписавшийся закрывает
 * соединение, первый подписавшийся — открывает.
 */
function createSharedStream(url: string): IStreamHandle {
  let source: EventSource | null = null;
  const listeners = new Set<Listener<ServerEvent>>();
  let lastEventId: string | null = null;

  const open = (): void => {
    const target = lastEventId ? `${url}?lastEventId=${lastEventId}` : url;
    source = new EventSource(target, { withCredentials: true });

    source.addEventListener('message', (event) => {
      lastEventId = event.lastEventId || lastEventId;
      const parsed = serverEventSchema.parse(JSON.parse(event.data));
      for (const listener of [...listeners]) listener(parsed);
    });
  };

  return {
    subscribe: (listener) => {
      listeners.add(listener);
      if (listeners.size === 1) open();

      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          source?.close();
          source = null;
        }
      };
    },
  };
}

export const appStream = createSharedStream('/api/events');
```

Что добавить в реальном приложении:

- **`lastEventId` в замыкании** — при переоткрытии соединения руками (не браузерным
  автореконнектом) курсор надо передать самому; заголовок `Last-Event-ID` браузер ставит
  только при своём реконнекте.
- **watchdog на тишину** — как в [use-job-sse.ts](../apps/web/src/entities/job/model/transport/use-job-sse.ts):
  прокси может держать мёртвое соединение открытым бесконечно.
- **приостановка на скрытой вкладке** — `document.visibilitychange`. Для SSE обычно не
  нужно (поток дешёвый), для polling обязательно.
- **разделение по нескольким вкладкам** — `SharedWorker` или `BroadcastChannel`, если
  приложение открывают в пяти вкладках.

Дальше во всех примерах предполагается, что поток общий, а слой данных к нему только
подписывается.

## REST + RTK Query

### Polling: две опции и одна ловушка

```ts
const { data } = useGetJobQuery(jobId, {
  pollingInterval: 3_000,
  // Пауза, когда окно не в фокусе. Требует вызова setupListeners(store).
  skipPollingIfUnfocused: true,
});
```

RTK Query сам дедуплицирует запросы: если три компонента подписаны на один эндпоинт с
разными интервалами, победит **самый короткий**, а запрос будет один. Это удобно и это же
ловушка — «оптимизировать» интервал в одном месте бессмысленно, пока где-то рядом висит
компонент с `pollingInterval: 500`.

Ловушка вторая: `pollingInterval` живёт, пока жива подписка. Ушли со страницы — опрос
остановился; вернулись — начался заново. Не путайте с фоновой синхронизацией, для неё
нужен отдельный «вечный» подписчик через `store.dispatch(endpoints.getJob.initiate(...))`.

Условные запросы (`ETag`/`304`) в RTK Query из коробки не поддерживаются, и наивное
«разрешить 304 через `validateStatus`» делает хуже: статус пройдёт проверку, тело у `304`
пустое, и RTK Query затрёт кэш пустотой. Нужна обёртка над `baseQuery`, которая помнит тег
и последнее тело:

```ts
import { fetchBaseQuery, type BaseQueryFn, type FetchArgs } from '@reduxjs/toolkit/query';

const rawBaseQuery = fetchBaseQuery({ baseUrl: '/api' });
const conditional = new Map<string, { etag: string; data: unknown }>();

export const baseQueryWithEtag: BaseQueryFn<string | FetchArgs> = async (
  args,
  api,
  extraOptions,
) => {
  const request: FetchArgs = typeof args === 'string' ? { url: args } : args;
  const known = conditional.get(request.url);

  const result = await rawBaseQuery(
    {
      ...request,
      headers: { ...request.headers, ...(known ? { 'If-None-Match': known.etag } : {}) },
      // Без этого fetchBaseQuery отклонит 304 как ошибку.
      validateStatus: (response) => response.ok || response.status === 304,
    },
    api,
    extraOptions,
  );

  const response = result.meta?.response;
  // Тела нет — отдаём то, что помним, иначе кэш обнулится.
  if (response?.status === 304 && known) return { ...result, data: known.data };

  const etag = response?.headers.get('ETag');
  if (etag && result.data !== undefined) conditional.set(request.url, { etag, data: result.data });

  return result;
};
```

Если такая обёртка кажется чрезмерной — это сигнал, что polling здесь не тот транспорт:
весь смысл `304` в экономии трафика при частом опросе.

### SSE и long polling: `onCacheEntryAdded`

Это официальный механизм «streaming updates»: эндпоинт получает начальные данные обычным
запросом, а потом подписывается на поток и правит кэш точечно.

```ts
// entities/job/api.ts
import { createApi, fetchBaseQuery } from '@reduxjs/toolkit/query/react';

export const jobApi = createApi({
  reducerPath: 'jobApi',
  baseQuery: fetchBaseQuery({ baseUrl: '/api' }),
  tagTypes: ['Job'],
  endpoints: (build) => ({
    getJob: build.query<IJobSnapshot, string>({
      query: (jobId) => `jobs/${jobId}`,
      providesTags: (result, error, jobId) => [{ type: 'Job', id: jobId }],

      async onCacheEntryAdded(
        jobId,
        { updateCachedData, cacheDataLoaded, cacheEntryRemoved, dispatch },
      ) {
        let unsubscribe: (() => void) | undefined;

        try {
          // Ждём первый ответ: до него в кэше нечего править.
          await cacheDataLoaded;

          unsubscribe = appStream.subscribe((event) => {
            if (event.jobId !== jobId) return;

            if (event.type === 'gap') {
              // Курсор недостижим — стриминг не спасёт, нужен полный запрос.
              dispatch(jobApi.util.invalidateTags([{ type: 'Job', id: jobId }]));
              return;
            }

            updateCachedData((draft) => {
              // Дедуп по курсору: реконнект доигрывает уже применённое.
              if (event.seq <= draft.cursor) return;
              applyEvent(draft, event);
            });
          });
        } catch {
          // cacheEntryRemoved разрешился раньше cacheDataLoaded — это норма.
        }

        // Единственная точка уборки: сработает и при отписке последнего компонента,
        // и при ошибке выше.
        await cacheEntryRemoved;
        unsubscribe?.();
      },
    }),

    cancelJob: build.mutation<IJobSnapshot, string>({
      query: (jobId) => ({ url: `jobs/${jobId}/cancel`, method: 'POST' }),
      // Состояние приедет событием, поэтому инвалидация тут скорее страховка.
      invalidatesTags: (result, error, jobId) => [{ type: 'Job', id: jobId }],
    }),
  }),
});
```

Что здесь важно:

- **`try/catch` вокруг `await cacheDataLoaded` обязателен.** Если подписку сняли раньше,
  чем пришёл первый ответ, промис отклонится — без catch получите необработанное
  отклонение.
- **`updateCachedData` — immer-драфт.** Мутируем черновик, RTK Query сам разошлёт патч.
  Внутри — та же чистая функция `applyEvent`, что и в остальном коде.
- **`cacheEntryRemoved` — единственная точка уборки.** Соединение (или отписка от общего
  потока) закрывается там и только там.
- **Дыра лечится инвалидацией.** `invalidateTags` заставит эндпоинт сходить за полным
  состоянием — тот самый путь «догнать», о котором правило № 3.

Long polling в этой схеме выглядит так же, только вместо подписки на поток — цикл:

```ts
async onCacheEntryAdded(jobId, { updateCachedData, cacheDataLoaded, cacheEntryRemoved }) {
  const controller = new AbortController();
  // Гонка: что бы ни случилось раньше — уборка произойдёт один раз.
  void cacheEntryRemoved.then(() => controller.abort());

  try {
    const initial = await cacheDataLoaded;
    let cursor = initial.data.cursor;

    while (!controller.signal.aborted) {
      const response = await fetch(`/api/jobs/${jobId}/updates?since=${cursor}`, {
        signal: controller.signal,
      });
      const batch = updatesSchema.parse(await response.json());

      updateCachedData((draft) => {
        for (const event of batch.events) applyEvent(draft, event);
      });
      cursor = batch.cursor;
    }
  } catch {
    // abort при снятии подписки — не ошибка
  }
}
```

Обратите внимание: `cacheEntryRemoved` подписан **до** `await cacheDataLoaded`. Иначе
между этими двумя строками остаётся окно, в котором отписка не будет замечена и цикл
уйдёт работать в пустоту.

## REST + TanStack Query

### Polling: `refetchInterval` и его функциональная форма

```ts
const { data } = useQuery({
  queryKey: ['job', jobId],
  queryFn: () => fetchJob(jobId),
  // Функция получает query и может вернуть false, чтобы остановить опрос.
  refetchInterval: (query) => {
    const status = query.state.data?.status;
    if (status && ['done', 'failed', 'cancelled'].includes(status)) return false;
    // Разгоняемся при ошибках вместо ровного интервала.
    return query.state.fetchFailureCount > 0 ? 15_000 : 2_000;
  },
  // По умолчанию опрос замирает в фоновой вкладке. Включать осознанно.
  refetchIntervalInBackground: false,
  staleTime: 1_000,
});
```

Функциональная форма — то, чего нет в RTK Query «из коробки»: остановка опроса по данным
и адаптивный интервал описываются декларативно.

Условные запросы: `queryFn` должен вернуть **предыдущие данные** при `304`, иначе кэш
затрётся `undefined`.

```ts
const fetchJob = async (jobId: string, previous?: IJobSnapshot): Promise<IJobSnapshot> => {
  const response = await fetch(`/api/jobs/${jobId}`, {
    headers: previous?.etag ? { 'If-None-Match': previous.etag } : {},
  });
  if (response.status === 304 && previous) return previous;
  return jobSchema.parse(await response.json());
};

// в queryFn доступен доступ к текущему значению кэша
queryFn: ({ client, queryKey }) =>
  fetchJob(jobId, client.getQueryData<IJobSnapshot>(queryKey)),
```

### SSE: подписка снаружи, запись в кэш

Официальная рекомендация для push-обновлений — не пытаться уложить поток в `queryFn`, а
писать в кэш напрямую через `queryClient.setQueryData`.

```ts
// app/providers/StreamProvider.tsx
'use client';

export function StreamProvider({ children }: PropsWithChildren) {
  const queryClient = useQueryClient();

  useEffect(() => {
    const unsubscribe = appStream.subscribe((event) => {
      const key = ['job', event.jobId];

      if (event.type === 'gap') {
        // Дыра — просто помечаем как устаревшее, TanStack сам сходит за данными.
        void queryClient.invalidateQueries({ queryKey: key });
        return;
      }

      queryClient.setQueryData<IJobSnapshot>(key, (previous) => {
        if (!previous || event.seq <= previous.cursor) return previous;
        return applyEventImmutable(previous, event);
      });
    });

    return unsubscribe;
  }, [queryClient]);

  return children;
}
```

Три детали, без которых это ломается в проде:

- **`setQueryData` не создаст запись, если её нет** — вернули `undefined`, значит компонент
  ещё не запрашивал эту сущность. Это правильно: подписка не должна наполнять кэш данными,
  которых никто не просил (иначе `gcTime` будет держать мусор).
- **Иммутабельность.** В отличие от RTK Query здесь нет immer-драфта: возвращаем новый
  объект.
- **`staleTime`.** Если данные приходят потоком, ставьте `staleTime: Infinity` и полагайтесь
  на события — иначе окно/реконнект спровоцируют лишние перезапросы поверх свежего кэша.

### Long polling: два варианта

Вариант «внутри кэша» — висящий `queryFn` плюс немедленный повтор:

```ts
useQuery({
  queryKey: ['job-updates', jobId, cursor],
  queryFn: ({ signal }) => fetchUpdates(jobId, cursor, signal),
  // Запрос сам висит на сервере, поэтому повторяем сразу после его завершения.
  refetchInterval: 1,
  gcTime: 0,
});
```

Работает, но курсор попадает в `queryKey` — на каждом ответе создаётся новая запись кэша,
и приходится следить за `gcTime`. Пригодно для одного экрана, не для приложения.

Вариант «снаружи», предпочтительный: тот же цикл, что в примере с RTK Query, живёт в
`StreamProvider` рядом с SSE и пишет через `setQueryData`. Тогда транспорт снова
подменяемый, а компоненты про него ничего не знают.

Отдельно есть `experimental_streamedQuery` — обёртка для `AsyncIterable`, которая
складывает чанки в массив и держит запрос в состоянии `fetching`, пока поток не кончится:

```ts
import { experimental_streamedQuery as streamedQuery } from '@tanstack/react-query';

const options = queryOptions({
  queryKey: ['job-log', jobId],
  queryFn: streamedQuery({
    streamFn: () => readSseAsAsyncIterable(`/api/jobs/${jobId}/stream`),
    refetchMode: 'reset',
  }),
});
```

Это про **конечные** потоки, которые накапливаются в массив (логи, чанки LLM-ответа), а не
про бесконечную подписку на изменения сущности. И это `experimental_` — API может
поменяться.

## RTK Query против TanStack Query

| | RTK Query | TanStack Query |
|---|---|---|
| Polling | `pollingInterval`, `skipPollingIfUnfocused` | `refetchInterval` (+ функция), `refetchIntervalInBackground` |
| Остановка опроса по данным | вручную (менять опции хука) | `refetchInterval: () => false` |
| Стриминг | встроенный хук `onCacheEntryAdded` | подписка снаружи + `setQueryData` |
| Точечный патч кэша | immer-драфт в `updateCachedData` | иммутабельный апдейтер |
| Инвалидация | теги (`invalidatesTags`) | ключи (`invalidateQueries`) |
| Где живёт логика транспорта | внутри описания эндпоинта | в отдельном провайдере |
| Дедупликация одинаковых подписок | из коробки | из коробки |

Практический вывод: **RTK Query** удобнее, когда стриминг привязан к конкретному эндпоинту
и хочется держать всё рядом с его описанием; заодно вы получаете уборку по
`cacheEntryRemoved` бесплатно. **TanStack Query** удобнее, когда поток один на приложение
и раздаёт события по многим ключам — писать в кэш снаружи естественнее, чем прошивать
подписку в каждый эндпоинт.

Что не стоит делать ни там, ни там: складывать события в отдельный локальный стейт «рядом»
с кэшем. Получите две правды и расхождение после первой же мутации.

## GraphQL + Apollo

В Apollo Client 4 всё разложено по точкам входа: ядро — `@apollo/client`, хуки —
`@apollo/client/react`, линки — `@apollo/client/link/*`. Observable теперь из **rxjs**
(он же peer-зависимость), это важно при написании своих линков.

### Polling

```ts
import { useQuery } from '@apollo/client/react';

const { data, startPolling, stopPolling } = useQuery(GET_JOB, {
  variables: { id: jobId },
  pollInterval: 3_000, // 0 — опроса нет
  notifyOnNetworkStatusChange: false, // иначе рендер на каждый цикл опроса
});
```

`pollInterval` работает на уровне запроса, а нормализованный кэш сам разошлёт изменения
всем компонентам, которые читают эти же поля. Это сильная сторона Apollo: точечный апдейт
одной сущности обновляет весь UI, где она встречается.

### Подписки: какой транспорт выбрать

| Транспорт | Как включить | Когда |
|---|---|---|
| **WebSocket (`graphql-ws`)** | `GraphQLWsLink` из `@apollo/client/link/subscriptions` | рекомендация Apollo по умолчанию, нужен двусторонний канал |
| **HTTP multipart** | ничего не нужно: обычный `HttpLink` сам добавляет заголовки для подписки | когда не хочется второго протокола и лимита соединений |
| **SSE (`graphql-sse`)** | свой `ApolloLink` поверх `createClient` | когда нужен именно SSE: прокси-дружелюбный, автореконнект |

WebSocket-вариант:

```ts
import { ApolloClient, ApolloLink, HttpLink, InMemoryCache } from '@apollo/client';
import { GraphQLWsLink } from '@apollo/client/link/subscriptions';
import { OperationTypeNode } from 'graphql';
import { createClient } from 'graphql-ws';

const httpLink = new HttpLink({ uri: '/graphql' });
const wsLink = new GraphQLWsLink(createClient({ url: 'wss://api.example.com/graphql' }));

const link = ApolloLink.split(
  ({ operationType }) => operationType === OperationTypeNode.SUBSCRIPTION,
  wsLink,
  httpLink,
);

export const client = new ApolloClient({ link, cache: new InMemoryCache() });
```

SSE-вариант (свой линк поверх `graphql-sse`; учтите rxjs-Observable в v4):

```ts
import { ApolloLink, type FetchResult, type Operation } from '@apollo/client';
import { print } from 'graphql';
import { createClient, type Client, type ClientOptions } from 'graphql-sse';
import { Observable } from 'rxjs';

class SSELink extends ApolloLink {
  private readonly client: Client;

  constructor(options: ClientOptions) {
    super();
    this.client = createClient(options);
  }

  override request(operation: Operation): Observable<FetchResult> {
    return new Observable((subscriber) =>
      this.client.subscribe<FetchResult>(
        { ...operation, query: print(operation.query) },
        {
          next: (value) => subscriber.next(value),
          error: (error) => subscriber.error(error),
          complete: () => subscriber.complete(),
        },
      ),
    );
  }
}

// singleConnection: true — все подписки идут в один SSE-поток. Для HTTP/1.1 это
// единственный способ не упереться в шесть соединений.
export const sseLink = new SSELink({
  url: '/graphql/stream',
  singleConnection: true,
  headers: () => ({ Authorization: `Bearer ${getToken()}` }),
});
```

Здесь `graphql-sse` выигрывает у голого `EventSource` в главном: он умеет отправлять
заголовки (запрос идёт через `fetch`), поэтому `Authorization` работает нормально.

### Как события попадают в кэш

Два пути. Первый — `subscribeToMore`, когда подписка дополняет конкретный запрос:

```ts
const { data, subscribeToMore } = useQuery(GET_JOB, { variables: { id: jobId } });

useEffect(
  () =>
    subscribeToMore({
      document: JOB_EVENTS,
      variables: { id: jobId },
      updateQuery: (prev, { subscriptionData }) => {
        const event = subscriptionData.data.jobEvents;
        if (event.seq <= prev.job.cursor) return prev; // дедуп
        return { job: applyEventImmutable(prev.job, event) };
      },
    }),
  [subscribeToMore, jobId],
);
```

Второй — `useSubscription` с записью в нормализованный кэш. Если подписка возвращает те же
поля той же сущности (`id` + `__typename`), Apollo смёржит их сам, и `updateQuery` не
нужен вовсе:

```ts
useSubscription(JOB_UPDATED, {
  variables: { id: jobId },
  onData: ({ client, data }) => {
    const job = data.data?.jobUpdated;
    if (!job) return;
    // Обычно достаточно того, что ответ содержит id и изменённые поля:
    // нормализованный кэш обновит все запросы, где встречается эта сущность.
    client.cache.modify({
      id: client.cache.identify(job),
      fields: { progress: () => job.progress, status: () => job.status },
    });
  },
});
```

Правило то же, что и в REST: **события правят кэш, а не локальный стейт**, и на каждый
апдейт нужен дедуп по курсору или версии.

### Чего подписки не заменяют

`@defer` и `@stream` — про инкрементальную доставку **одного** ответа (сначала главное,
потом медленные поля). Это не канал обновлений и не замена подпискам, хотя транспортно
выглядит похоже — multipart-ответ. Если вам нужно «показать список быстро, а тяжёлые
агрегаты подтянуть» — это `@defer`; если «узнавать об изменениях» — подписка или polling.

## React SPA против Next.js

### SPA (Vite, CRA, любая клиентская сборка)

Всё просто: транспорт живёт в браузере, весь код — клиентский, dev-прокси отдаёт `/api` на
бэкенд. Ровно то, что в этом репозитории. Единственное, за чем следить, — лимит соединений
и общий поток на приложение.

### Next.js: где что живёт

| Что | Где может жить | Комментарий |
|---|---|---|
| `EventSource`, `useQuery`, подписки | только client components (`'use client'`) | в RSC нет ни браузерных API, ни времени жизни, ни состояния |
| Начальные данные | RSC / `PreloadQuery` / серверный `queryClient.prefetchQuery` | приходят с первым HTML, транспорт стартует уже с наполненным кэшем |
| SSE-эндпоинт | route handler (`app/api/.../route.ts`) | обычный Web Streams API |
| Long polling эндпоинт | route handler | помните про лимит времени выполнения функции |
| Мутации | server actions или обычный REST/GraphQL | server actions не умеют стримить обновления |

**SSE в route handler:**

```ts
// app/api/jobs/[id]/stream/route.ts
export const runtime = 'nodejs'; // edge тоже умеет стримить, но у него другой рантайм
export const dynamic = 'force-dynamic'; // страховка от префетча и любых попыток кэшировать

export async function GET(request: Request, ctx: RouteContext<'/api/jobs/[id]'>) {
  const { id } = await ctx.params; // в App Router params — это Promise
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    start(controller) {
      const send = (event: string, data: unknown): void => {
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };

      const unsubscribe = subscribeToJob(id, (event) => send(event.type, event));
      const heartbeat = setInterval(() => send('heartbeat', { ts: Date.now() }), 5_000);

      // Единственный сигнал об уходе клиента в route handler.
      request.signal.addEventListener('abort', () => {
        clearInterval(heartbeat);
        unsubscribe();
        controller.close();
      });
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
```

Что специфично именно для Next.js:

- **`request.signal`** — аналог `req.on('close')` из Node-мира. Без него подписка и
  heartbeat переживут клиента.
- **Кэширование.** С Next 15 GET-обработчики по умолчанию не кэшируются (до этого
  кэшировались статически). В Next 16 с Cache Components кэширование полностью
  добровольное — `use cache`. Но `dynamic = 'force-dynamic'` на стриминговом роуте всё
  равно стоит поставить явно: это дешёвая защита от того, что кто-то включит кэш выше по
  дереву.
- **Serverless и лимит времени.** Долгие соединения упираются в максимальную длительность
  функции (у Vercel — `maxDuration`, зависит от плана и рантайма). Практический вывод: SSE
  живёт до этого лимита, потом соединение рвётся — и вы обязаны корректно переподключаться
  по `Last-Event-ID`. Реконнект в serverless не край случая, а нормальный режим работы.
- **Несколько инстансов.** Событие, порождённое в одном лямбда-инстансе, не попадёт к
  клиенту, висящему на другом. Нужен внешний pub/sub (Redis, Ably, Pusher, Supabase
  Realtime) — либо потоки выносятся в отдельный долгоживущий сервис, а Next остаётся
  фронтендом.
- **CDN и polling.** В Next-приложении за CDN polling с `ETag` внезапно выигрывает: `304`
  часто отдаёт край, до вашего сервера запрос не доходит вовсе. Для SSE край, наоборот,
  проблема — нужно убедиться, что стриминговый роут не проксируется с буферизацией.

**Начальные данные без лишнего запроса.** Транспорт не должен первым делом идти за
состоянием, если сервер уже его отрендерил:

```tsx
// app/jobs/[id]/page.tsx  (RSC)
export default async function JobPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const queryClient = new QueryClient();
  await queryClient.prefetchQuery({ queryKey: ['job', id], queryFn: () => getJob(id) });

  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      <JobMonitor jobId={id} /> {/* 'use client', подписывается на поток */}
    </HydrationBoundary>
  );
}
```

Для Apollo то же самое делает `@apollo/client-integration-nextjs`: `registerApolloClient`
для RSC и `ApolloNextAppProvider` для клиента. Важная оговорка из их документации: данные,
запрошенные в RSC, **не** обновляются в браузере — если та же сущность живёт и в
client-компоненте, следите, чтобы не появилось двух расходящихся копий. Для стриминга это
означает простое правило: **сущности, живущие в потоке, запрашивайте в клиентском слое**, а
RSC используйте для гидрации кэша, а не для параллельного источника правды.

### Итог по различиям

| | React SPA | Next.js App Router |
|---|---|---|
| Где транспорт | везде | только `'use client'` |
| Начальные данные | первый запрос транспорта | RSC-префетч + гидрация кэша |
| Свой SSE-эндпоинт | отдельный бэкенд | route handler рядом с фронтом |
| Кэш HTTP | нет | есть и агрессивный: контролировать явно |
| Лимит времени соединения | нет | есть, если деплой serverless |
| Масштабирование потоков | вопрос бэкенда | вопрос вашего же деплоя |
| Главная ловушка | лимит 6 соединений | «почему мой SSE рвётся каждые N секунд» |

## Чеклист прод-готовности

Транспорт:

- [ ] один поток на приложение, а не на компонент;
- [ ] курсор в каждом событии и дедуп по нему на клиенте;
- [ ] путь «догнать состояние» при дыре: инвалидация + полный запрос;
- [ ] heartbeat с сервера и watchdog на клиенте;
- [ ] backoff с джиттером на реконнекте;
- [ ] свой таймаут на каждый запрос (прокси может держать его вечно);
- [ ] уборка подписок и таймеров в единственной точке.

Сервер:

- [ ] `X-Accel-Buffering: no` и отключённая буферизация на прокси;
- [ ] таймаут long polling меньше `proxy_read_timeout`;
- [ ] снятие подписки на `close` и метрика числа открытых потоков;
- [ ] pub/sub, если инстансов больше одного;
- [ ] ограниченный журнал событий и честный ответ «курсор недостижим».

Наблюдаемость:

- [ ] лаг доставки (событие → клиент) в процентилях, не в среднем;
- [ ] счётчик реконнектов и открытых потоков как алерт-метрика;
- [ ] доля `304` для polling — прямой индикатор, что интервал подобран неверно;
- [ ] логировать `Last-Event-ID` при реконнекте: длинные откаты означают дыры в журнале.

## Источники

- [RTK Query: Polling](https://redux-toolkit.js.org/rtk-query/usage/polling) —
  `pollingInterval`, `skipPollingIfUnfocused`.
- [RTK Query: Streaming Updates](https://redux-toolkit.js.org/rtk-query/usage/streaming-updates) —
  `onCacheEntryAdded`, `cacheDataLoaded`, `cacheEntryRemoved`, `updateCachedData`.
- [TanStack Query: useQuery](https://tanstack.com/query/v5/docs/framework/react/reference/useQuery) —
  `refetchInterval` и его функциональная форма, `refetchIntervalInBackground`.
- [TanStack Query: streamedQuery](https://tanstack.com/query/v5/docs/reference/streamedQuery) —
  `experimental_streamedQuery`, режимы `refetchMode`.
- [Apollo Client: Subscriptions](https://www.apollographql.com/docs/react/data/subscriptions) —
  `graphql-ws`, multipart-подписки, `subscribeToMore`, `useSubscription`.
- [Apollo Client: Queries](https://www.apollographql.com/docs/react/data/queries) —
  `pollInterval`, `startPolling`/`stopPolling`.
- [Migrating to Apollo Client 4.0](https://www.apollographql.com/docs/react/migrating/apollo-client-4-migration) —
  точки входа `@apollo/client/react`, переход на rxjs Observable.
- [graphql-sse: Recipes](https://the-guild.dev/graphql/sse/recipes) — свой `ApolloLink`,
  single connection против distinct connections.
- [Apollo Client: Next.js App Router](https://www.apollographql.com/docs/react/integrations/nextjs) —
  `registerApolloClient`, `ApolloNextAppProvider`, оговорка про данные из RSC.
- [Next.js: route.js](https://nextjs.org/docs/app/api-reference/file-conventions/route) —
  стриминг через Web Streams API, кэширование GET, segment config.
- [Next.js: Caching](https://nextjs.org/docs/app/getting-started/caching) — Cache Components
  и `use cache`.
