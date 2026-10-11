# Tasks — qtranslate-port

- [x] T1 backend-ядро (слайс 1): `translate_text` через AI plain-text, захват выделения,
  inline-вставка, команды, глобальные хоткеи. Без зависимостей.
- [x] T2 попап и хоткеи в UI (слайс 1): окно `?window=translate-popup`, компонент,
  настройки хоткеев, озвучка R20. Контракт — interfaces.md (параллельно с T1).
- [x] T3 кабинет (слайс 2): панель ввода, instant, обратный перевод, история, пины
  языков, удаление переносов. blocked-by: T1.
- [x] T4 сравнение и пресеты (слайс 2): primary+вторичные, пресеты, ключи на эндпоинт.
  blocked-by: T1.
- [x] T5 экранный OCR (слайс 3): рамка, системный OCR, перевод/копия. blocked-by: T1.
- [x] T6 справочники (слайс 3): Wiktionary/Wikipedia, Commons, CSV-глоссарий.
  Без зависимостей от T1 (свой HTTP из Rust).
- [x] T7 AI-текст (слайс 4): суммаризация, рерайт, правила автоправки. blocked-by: T1.
- [x] T8 документы (слайс 4): extract + chunk + progress + cancel. blocked-by: T1.
- [x] T9 oracle-приёмка и закрытие. blocked-by: T1–T8.

G3: каждый in-spec → ≥1 задаче (таблица в manifest.md); каждая задача → ≥1 R.
