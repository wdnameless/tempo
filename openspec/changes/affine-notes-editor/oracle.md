# Oracle — affine-notes-editor

Модель: `nullform-gateway/gemini-3.8-flash-high` (flash-class → двойная приёмка + финальный проход после сверки).

## Проходы (слепые: манифест + продукт, без proposal/spec/tasks)

- **Pass 1** (`agent://OraclePass1`): ACCEPT. Все R01–R10 covered; bench open 4.23мс, p95 25.82мс, bundle +6.99КБ. Concern: холодный p95 54.20мс под фоновой нагрузкой.
- **Pass 2** (`agent://OraclePass2`): REJECT. Причины: typing p95 67.39мс (>50) + 18 eslint-ошибок (ref во время рендера, useless assignments).
- **Сверка** (оркестратор): обе причины подтверждены своей рукой (p95 76мс, 15 ошибок). Методика заморожена — чиню код: инкрементальные декорации (RangeSet.map, статические Decoration, WeakMap-кеш, iterLines) + все lint-правки. 5 прогонов подряд p95 ≤32мс (20/32 свои + 24/31/26 агента), eslint 0/0, 122/122.
- **Final** (`agent://OracleFinal`): ACCEPT. Все R01–R10 covered с file:line; bench ×2: p95 9.12/15.75мс, open 5.61/6.21мс; lint 0/0; concerns none.

## Итог

ACCEPT. R01–R10 done. R11–R13 deferred (граф — словом пользователя в G2; таблицы/БД и коллаборация — вне v1 по интервью), R14 dropped (цитата «Как сейчас: .md файлы»).

## Не вошло (deferred)

- R11 визуальный граф связей — после v1.
- R12 таблицы/БД как тип блока.
- R13 realtime-коллаборация.
