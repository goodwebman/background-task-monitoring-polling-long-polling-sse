import { useState } from 'react';

/**
 * Создаёт значение ровно один раз за жизнь компонента.
 *
 * `useState(factory)` вместо `useRef`: ленивый инициализатор гарантирует, что
 * фабрика вызовется единожды, и при этом ничего не читается из ref во время
 * рендера. Обычный `useRef(new Thing())` создавал бы объект на каждый рендер и
 * тут же выбрасывал — для коллектора статистики это потерянные счётчики.
 *
 * Важно: T не должен быть функцией — `useState` принял бы её за инициализатор.
 */
export function useLazyValue<T extends object>(factory: () => T): T {
  const [value] = useState(factory);
  return value;
}
