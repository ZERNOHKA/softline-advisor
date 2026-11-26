# Softline Advisor

Конкурсный прототип консультанта по выбору программного обеспечения и IT-решений. В рабочем пространстве можно искать по каталогу, уточнять требования, сравнивать предложения и получать локальный черновик КП после подтверждения выбора.

С готовым снимком SQLite запустите приложение из корня проекта. Нужен Node.js 24.12+.

```powershell
npm.cmd ci --ignore-scripts
npm.cmd run build
npm.cmd start
```

Откройте [Softline Advisor](http://127.0.0.1:3000). Express обслуживает интерфейс и API на одном адресе. При отсутствии SQLite сначала импортируйте разрешённые материалы по инструкции ниже. Ключ языковой модели настраивается в серверном `.env`. Вкладка «Каталог» работает при выключенной модели.

[Отчёт STAGE 05](docs/STAGE_05_REPORT.md) · [Предметная модель](docs/SUBJECT_RELEVANCE.md) · [Отчёт STAGE 04 и браузерные скриншоты](docs/STAGE_04_REPORT.md) · [Дизайн-система](docs/DESIGN_SYSTEM.md)

[Итог этапа](docs/STAGE_01_REPORT.md) · [Аудит](docs/DATA_AUDIT.md) · [Модель данных](docs/DATA_MODEL.md) · [Архитектура](docs/ARCHITECTURE.md)

[Правила Git и фиксация конкурсной версии](docs/CONTRIBUTING.md) · [Сторонние компоненты и происхождение кода](docs/PROVENANCE.md)

## Агент поддержки

Инструкция для 100milionseek и результаты проверки адаптера приведены в [отчёте об интеграции LLM](docs/LLM_INTEGRATION_REPORT.md).

Для воспроизведения двадцати синтетических сценариев с настроенным провайдером используйте `npm.cmd run llm:validate -- run-name`. Прогон измеряет качество отдельно от HTTP и сохраняет результат в игнорируемой папке `data/processed`. [Проверка STAGE 03.1](docs/STAGE_03_1_REPORT.md)

STAGE 02 добавляет многошаговый диалог над тем же каталогом. Для произвольных сообщений укажите разрешённый Chat Completions-совместимый провайдер в локальном `.env`. Скопируйте настройки из `.env.example`, задайте `AGENT_LLM_ENABLED=true`, адрес API, модель и ключ. Адрес заканчивается на корень API, например `/v1`. Приложение добавляет `/chat/completions`. При отключённой модели доступны точные операции с каталогом, ответ содержит `mode: LOCAL_CATALOG`. Остальные запросы требуют модели и возвращают `LLM_NOT_CONFIGURED`.

Для извлечения требований используется `AGENT_LLM_CONTRACT=compact`. При сравнительной проверке можно выбрать `full`. Агент выделяет до 35 секунд на ход. Для запуска исходных двадцати проверок и дополнительных формулировок используйте `npm.cmd run llm:validate -- run-name --extras`. [Проверка STAGE 03.2](docs/STAGE_03_2_REPORT.md)

```powershell
npm.cmd run build
npm.cmd start
```

В другом терминале запустите `npm.cmd run agent`. Вводите обычные сообщения. Для согласования можно написать «выбираю 413898», затем «подтверждаю выбор», если позиция присутствует в выдаче. Команды `/new`, `/sources`, `/trace`, `/reset` и `/quit` управляют инженерной сессией. Для `/trace` требуется `AGENT_TRACE_ENABLED=true` при локальном адресе сервера. Статус `/api/agent/status` показывает конфигурацию. Сессии записываются в отдельный `data/processed/agent.sqlite`.

Для документальных ответов импортируйте проверенные заметки командой `npm.cmd run knowledge:import -- --manifest knowledge/reviewed.json`. Отдельная база `data/processed/knowledge.sqlite` поддерживает версии и полнотекстовый поиск. В API поле `knowledge.confirmed` содержит использованные фрагменты, `resolution` разделяет решённые и открытые части, а `metrics` содержит замеры. Для проверки настроенного провайдера выполните `npm.cmd run llm:smoke -- --check`, для синтетических диалогов — `npm.cmd run llm:smoke`. Команды отправляют запросы только после установки `AGENT_LLM_SMOKE_ALLOWED=true` и включения самого адаптера.

[Итог STAGE 03](docs/STAGE_03_REPORT.md) · [База знаний](docs/KNOWLEDGE_BASE.md) · [Лицензирование](docs/LICENSING_MODEL.md) · [Оценка поиска](docs/RETRIEVAL_EVALUATION.md) · [Экономика](docs/ECONOMICS_MODEL.md)

Подтверждённый выбор создаёт локальный черновик. Доступность относится к дате фида, нулевая цена требует уточнения, стоимость покупки требует правил лицензирования. Передача специалисту формирует пакет со статусом `LOCAL_ONLY`.

После подтверждения выбора кнопка «Скачать PDF» выгружает текущий черновик. Имя заказчика можно ввести локально в карточке КП, оно используется только для формирования файла и не передаётся модели. На Windows обычно используется системный Arial. На Linux нужен DejaVu Sans или Noto Sans. Для другой установки задайте `QUOTE_PDF_FONT` полным путём к кириллическому TTF. Загрузка нового шрифта для Windows не требуется. Локальный пакет обращения можно сохранить кнопкой «Сохранить пакет JSON».

Для проверки уже установленного Ollama запустите сервер на loopback и укажите `AGENT_LLM_BASE_URL=http://127.0.0.1:11434/v1`, `AGENT_LLM_API_KEY=ollama-local`, `AGENT_LLM_MODEL=<установленная модель>`, `AGENT_LLM_CONTRACT=compact`, `AGENT_LLM_JSON_MODE=json`. Список имеющихся моделей выводит `ollama list`. После смены профиля перезапустите Express и проверьте синтетические сценарии перед демонстрацией. Проверенные локальные модели не прошли критерии рабочего резерва. [Результаты сравнения](docs/STAGE_05_REPORT.md#живые-проверки-и-резерв)

[Отчёт STAGE 02](docs/STAGE_02_REPORT.md) · [API агента](docs/AGENT_API.md) · [Устройство ядра](docs/AGENT_ARCHITECTURE.md) · [Данные сессии](docs/AGENT_DATA_MODEL.md) · [Правила решений](docs/AGENT_DECISION_POLICY.md) · [Инструменты](docs/AGENT_TOOLS.md)

## Запуск на Windows

Требуются Node.js 24.12+ со встроенным SQLite FTS5, npm и Python 3.11+ с SQLite FTS5. У Python нет дополнительных пакетов. Проверено с Node 24.22.3 и Python 3.11.9. Команды ниже выполняются в PowerShell из папки проекта. После клонирования понадобятся каталог и архив обращений из материалов задачи. Скачайте их через разрешённый канал организаторов, затем укажите локальные пути. Рабочая SQLite и сборка создаются командами ниже.

```powershell
node -v
node -e "new (require('node:sqlite').DatabaseSync)(':memory:').exec('CREATE VIRTUAL TABLE probe USING fts5(x)')"
python -c "import sqlite3; sqlite3.connect(':memory:').execute('CREATE VIRTUAL TABLE probe USING fts5(x)')"
```

Для новой копии проекта выполните команды ниже. Пути указывают на оригиналы организаторов. Менять их расположение не требуется.

```powershell
npm.cmd ci --ignore-scripts
$catalog = Join-Path $env:USERPROFILE 'Downloads/Mindbox.yml.gz.xml'
$chats = Join-Path $env:USERPROFILE 'Downloads/чаты поддержки.zip'
npm.cmd run audit -- --catalog "$catalog" --support "$chats"
npm.cmd run import -- --catalog "$catalog"
npm.cmd run verify
npm.cmd run build
npm.cmd start
```

По умолчанию API слушает `127.0.0.1:3000`. В другом терминале можно открыть карточку и проверить точное совпадение.

```powershell
Invoke-RestMethod 'http://127.0.0.1:3000/api/health'
(Invoke-RestMethod 'http://127.0.0.1:3000/api/products/search?q=300447985').items
Invoke-RestMethod 'http://127.0.0.1:3000/api/products/52446'
```

Для изменения адреса, порта или пути к БД используйте переменные окружения или скопируйте `.env.example` в `.env` для `npm start` и `npm run bench`. При запуске Python путь к БД задаётся ключом `--db`, импортёр также принимает переменную окружения `CATALOG_DB`. Для тестов другого расположения того же снимка задайте `$env:CATALOG_DB`. Ядро проверяет версию схемы и наличие активного импорта. Старый Node без FTS5 не откроет каталог.

## Контракт HTTP

| GET | Данные |
| --- | --- |
| `/api/health` | `status`, идентификатор активного импорта `runId` |
| `/api/catalog/stats` | Счётчики предложений, вендоров, категорий, нулевых и неизвестных цен. Дата фида, время импорта UTC и SHA-256 |
| `/api/products/search` | `items, page, limit, hasMore, query, appliedQuery`. При текстовом поиске у каждой строки есть `rankTier` |
| `/api/products/:id` | Карточка конкретного предложения, все атрибуты по порядку, описание, исходные признаки доставки и самовывоза, примечание к продаже |
| `/api/categories` | `id, name, parentId`. Опциональные `q`, `parent=<id>` или `parent=root` |
| `/api/vendors` | `id, name`. Опциональный фрагмент названия `q` |

Поиск и справочники принимают `page` от 1 до 1 000 000 и `limit` от 1 до 50. По умолчанию выдаётся первая страница из 20 элементов. Неизвестная карточка возвращает 404, пустой поиск — 200 с пустым массивом. Невалидные фильтры возвращают 400.

| Параметр поиска | Семантика |
| --- | --- |
| `q` | До 256 символов. Текст, название или артикул. При отсутствии возвращается список с заданными фильтрами |
| `vendor`, `category`, `group` | Нормализованное точное имя производителя, ID категории с потомками, исходный ID группы вариантов соответственно |
| `attr` | До шести повторений `имя=значение`, все условия обязательны. Например, `attr=Тип лицензии=Продление`. Значение для фильтра берётся из поля `value`, единица отдельно доступна в `unit` |
| `available` | `true`, `false`, `unknown`. Без фильтра выдаются все состояния |
| `minPrice`, `maxPrice`, `currency` | Включительные границы в основных единицах, до двух десятичных знаков через точку. Для бюджета обязательна валюта, в этом фиде `RUR`. Участвуют только положительные цены |

В ответах `priceMinor` и `oldPriceMinor` выражены в сотых долях валюты. `source_zero` сохраняет исходный ноль и требует проверки цены. Отсутствующая цена имеет `priceStatus=unknown` и значение `null`. `available` берётся непосредственно из фида. У каждой характеристики есть исходные `name, value, unit` и флаг `known`. Идентификатор, группа, артикул, характеристики, доступность и ссылка относятся к конкретной строке выдачи.

## Повторная проверка

Для браузерных тестов выполните `npm.cmd run test:e2e` после сборки. По умолчанию используется установленный Google Chrome. Для Chromium Playwright выполните `npm.cmd exec -- playwright install chromium` и задайте `$env:PLAYWRIGHT_CHANNEL='chromium'`. Фикстура подменяет только интерпретацию LLM в оговорённых тестах. Сессии, каталог, сравнение и КП обрабатывает Express.

Чтобы проверить настоящий провайдер через браузер, используйте `npm.cmd run test:e2e:live` с настроенной моделью и `AGENT_LLM_SMOKE_ALLOWED=true`. Команда отправляет один синтетический запрос и выводит статус и измерения. Для сохранения скриншотов задайте `$env:STAGE04_SCREENSHOTS='docs/screenshots/stage04'`. Для разработки с HMR можно запустить `npm.cmd run dev:web` одновременно с собранным API на стандартном порту 3000.

```powershell
npm.cmd run verify -- --out data/processed/first.json
npm.cmd run import -- --catalog "$catalog"
npm.cmd run verify -- --baseline data/processed/first.json
python scripts/compare_source.py --catalog "$catalog"
npm.cmd test
npm.cmd run typecheck
npm.cmd run lint
npm.cmd run format:check
npm.cmd run bench
```

Интеграционные ожидания привязаны к SHA-256 из аудита. Модульные проверки повреждённых записей создают временные тестовые БД. Сценарии будущего диалога собраны в [agent-scenarios.json](tests/agent-scenarios.json). Исходники организаторов, приватное распределение обращений, локальная БД и `.env` исключены из Git.
