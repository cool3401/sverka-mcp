# sverka-mcp — MCP-сервер «Сверки»

[![cool3401/sverka-mcp MCP server](https://glama.ai/mcp/servers/cool3401/sverka-mcp/badges/score.svg)](https://glama.ai/mcp/servers/cool3401/sverka-mcp)

> Листинг на Glama: [glama.ai/mcp/servers/cool3401/sverka-mcp](https://glama.ai/mcp/servers/cool3401/sverka-mcp) — бейдж качества и онлайн-тест через MCP Inspector появятся после индексации каталога.
Проверка российских компаний и ИП по ИНН в ChatGPT, Claude и других
ассистентах: вердикт по факторам риска + данные открытых государственных
реестров (ЕГРЮЛ/ЕГРИП, реестр МСП, ГИР БО, ЕРКНМ, арбитраж, санкционные
списки, ФССП, ЦБ, РНП, госконтракты ЕИС по данным «ГосЗатраты» CC BY 4.0,
товарные знаки, Федресурс).

Сервер — обёртка публичного API `https://sverka.store/api/v1/check`
(документация: https://sverka.store/api). Лимиты ключа — по тарифу вашего
аккаунта: Free — 100 проверок в сутки, Pro — 1 000, Business — 10 000.
Оба инструмента выполняют полный запрос проверки: вызов `get_source` расходует
квоту так же, как `check_company`.

## Получение ключа

1. Войдите на https://sverka.store (кнопка «Войти»).
2. Личный кабинет → раздел «API-доступ» → «Выпустить ключ».
3. Ключ показывается один раз — скопируйте сразу.

## Настройка в Claude Desktop

`~/Library/Application Support/Claude/claude_desktop_config.json` (macOS):

```json
{
  "mcpServers": {
    "sverka": {
      "command": "node",
      "args": ["/абсолютный/путь/к/sverka-mcp/build/index.js"],
      "env": { "SVERKA_API_KEY": "svk_ваш_ключ" }
    }
  }
}
```

После сохранения полностью перезапустите Claude Desktop.

## Инструменты

- **check_company** `{inn}` — вердикт («Уровень риска: …»), сводка и состояние
  всех источников проверки. Компактный текст для диалога.
- **get_source** `{inn, source}` — полный JSON одного источника
  (`msp`, `egrul`, `bfo`, `kad`, `erknm`, `eis`, `ofac`, …), когда нужны
  детали: периоды бухотчётности, список дел, контракты.

## Переменные окружения

| Переменная | Значение |
|---|---|
| `SVERKA_API_KEY` | ключ вида `svk_…` (обязателен для вызовов; без него инструменты вернут подсказку) |
| `SVERKA_API_BASE` | необязательно, база API (по умолчанию `https://sverka.store`) |

## Разработка

```bash
npm install
npm run build
node build/index.js   # stdio; логи — только в stderr
```

Сборка и публикация: пакет публикуется в npm отдельным решением владельца;
пока ставится из этого каталога репозитория. Заявки в каталоги MCP-серверов
(mcp.so, glama.ai, mcpservers.org, Smithery) — готовые тексты и чек-лист
владельца в README-MCP-SUBMIT.md в корне репозитория; конфигурация Smithery
в smithery.yaml рядом (актуальный путь публикации Smithery для stdio —
MCPB-бандл, см. тот же чек-лист).
