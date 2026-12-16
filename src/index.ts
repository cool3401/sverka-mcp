import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";

// MCP-сервер «Сверки» (SV-46; SV-134: кэш сеанса, поиск по названию, лимиты
// get_source, источник лицензий): проверка российских компаний по ИНН из
// открытых реестров. Обёртка публичного API https://sverka.store (SV-45),
// ключ — бесплатный из личного кабинета sverka.store/account, 100 запросов
// в сутки. Источники данных: ЕГРЮЛ/ЕГРИП, реестр МСП, ГИР БО, ЕРКНМ, КАД,
// лицензии ведомств, санкционные списки ООН/OFAC/Росфинмониторинга, ФССП,
// ЦБ, РНП, госконтракты ЕИС (данные проекта «ГосЗатраты», CC BY 4.0),
// товарные знаки, Федресурс.

import { ReportCache, truncateSourcePayload } from "./util.js";
import { createNicheTools } from "./tools.js";

const API_BASE = (process.env.SVERKA_API_BASE ?? "https://sverka.store").replace(/\/$/, "");
const API_KEY = process.env.SVERKA_API_KEY?.trim() ?? "";

const SOURCE_KEYS = [
  "msp",
  "cbr",
  "fssp",
  "unitedNations",
  "ofac",
  "rosfinmonitoring",
  "npd",
  "bfo",
  "sschr",
  "kad",
  "erknm",
  "taxmode",
  "tm",
  "rnp",
  "eis",
  "egrul",
  "licenses",
  "fedresurs",
  "pbRelations",
] as const;

interface ApiSourceResult {
  status: "available" | "unavailable";
  reason?: string;
  fact?: {
    source?: string;
    date?: string | null;
    data?: unknown;
  };
}

interface ApiReport {
  inn: string;
  checkedAt: string;
  verdict: { level: string; label: string; summary: string; riskLevelText: string; advice: string };
  sources: Record<string, ApiSourceResult>;
}

// Кэш проверки в сеансе (SV-134): check_company + get_source по одной
// компании = одно списание квоты вместо одного на каждый инструмент.
// Случайный ИНН другого пользователя в общий кэш не попадает — кэш живёт
// только внутри этого stdio-процесса.
const REPORT_CACHE_TTL_MS = 10 * 60 * 1000;
const reportCache = new ReportCache<ApiReport>(REPORT_CACHE_TTL_MS, 50);

async function callCheckApi(
  inn: string,
): Promise<{ ok: true; report: ApiReport } | { ok: false; error: string }> {
  const cached = reportCache.get(inn);
  if (cached) return { ok: true, report: cached };
  if (!API_KEY) {
    return {
      ok: false,
      error:
        "Не задан ключ API. Получите бесплатный ключ в личном кабинете https://sverka.store/account и укажите его в переменной окружения SVERKA_API_KEY при настройке сервера.",
    };
  }
  let response: Response;
  try {
    response = await fetch(`${API_BASE}/api/v1/check?inn=${encodeURIComponent(inn)}`, {
      headers: { Authorization: `Bearer ${API_KEY}`, Accept: "application/json" },
      signal: AbortSignal.timeout(120_000),
    });
  } catch (error) {
    return { ok: false, error: `API не ответил: ${error instanceof Error ? error.message : "сетевая ошибка"}` };
  }
  const payload = (await response.json().catch(() => null)) as (ApiReport & { error?: string }) | null;
  if (!payload) {
    return { ok: false, error: `API вернул не-JSON ответ (HTTP ${response.status}).` };
  }
  if (!response.ok) {
    return { ok: false, error: payload.error ?? `API ответил HTTP ${response.status}.` };
  }
  reportCache.set(inn, payload);
  return { ok: true, report: payload };
}

function textContent(text: string) {
  return { content: [{ type: "text" as const, text }] };
}

function errorText(text: string) {
  return { ...textContent(text), isError: true };
}

// Данные источников разные по форме, поэтому в компактной выдаче — статус,
// дата среза и первоисточник; полный JSON источника отдаёт отдельный инструмент.
function describeSource(result: ApiSourceResult): string {
  if (result.status === "unavailable") {
    return `недоступен: ${result.reason ?? "причина не указана"}`;
  }
  const parts = ["данные получены"];
  if (result.fact?.date) parts.push(`дата данных ${result.fact.date}`);
  if (result.fact?.source) parts.push(result.fact.source);
  return parts.join(" · ");
}

function formatReport(report: ApiReport): string {
  const lines = [
    `ИНН ${report.inn} — ${report.verdict.label} (${report.verdict.riskLevelText})`,
    `Проверено: ${report.checkedAt}`,
    "",
    report.verdict.summary,
    "",
    `Совет Сверки: ${report.verdict.advice}`,
    "",
    "Источники:",
  ];
  for (const key of SOURCE_KEYS) {
    const source = report.sources[key];
    if (!source) continue;
    lines.push(`- ${key}: ${describeSource(source)}`);
  }
  lines.push(
    "",
    "«Запись не найдена» ≠ компания безопасна. Детали любого источника — инструментом get_source; карточка: " +
      `https://sverka.store/company/${report.inn}`,
  );
  return lines.join("\n");
}

function createServer(): McpServer {
  const server = new McpServer({ name: "sverka", version: "0.1.0" });

  server.registerTool(
    "check_company",
    {
      description:
        "Проверить российскую компанию или ИП по ИНН: вердикт по факторам риска и состояние источников открытых реестров (ЕГРЮЛ, МСП, бухотчётность, арбитраж, санкционные списки, ФССП, госконтракты и другие).",
      inputSchema: z.object({
        inn: z
          .string()
          .regex(/^\d{10,12}$/, "ИНН — 10 цифр (юрлицо) или 12 цифр (ИП)")
          .describe("ИНН организации (10 цифр) или ИП (12 цифр)"),
      }),
    },
    async ({ inn }) => {
      const result = await callCheckApi(inn);
      if (!result.ok) return errorText(result.error);
      return textContent(formatReport(result.report));
    },
  );

  server.registerTool(
    "get_source",
    {
      description:
        "Полные данные одного источника по ИНН из проверки check_company: факт целиком в JSON (например, периоды бухотчётности, список арбитражных дел или контрактов). Не расходует квоту повторно для недавней проверки того же ИНН.",
      inputSchema: z.object({
        inn: z.string().regex(/^\d{10,12}$/).describe("ИНН организации или ИП"),
        source: z.enum(SOURCE_KEYS).describe("Какой источник выдать целиком"),
        limit: z
          .number()
          .int()
          .min(1)
          .max(500)
          .optional()
          .describe("Срезать длинные списки (дела, контракты, производства) до топ-N записей — бережёт контекст диалога"),
      }),
    },
    async ({ inn, source, limit }) => {
      const result = await callCheckApi(inn);
      if (!result.ok) return errorText(result.error);
      const payload = result.report.sources[source];
      if (!payload) {
        return errorText(`Источник ${source} в отчёте по этому ИНН отсутствует.`);
      }
      if (!limit) return textContent(JSON.stringify(payload, null, 1));
      const outcome = truncateSourcePayload(payload, limit);
      const suffix = outcome.truncatedArrays > 0 ? `\n\n(длинные списки срезаны до ${limit} записей; полный JSON — тем же инструментом без limit)` : "";
      return textContent(JSON.stringify(outcome.payload, null, 1) + suffix);
    },
  );

  server.registerTool(
    "search_company",
    {
      description:
        "Найти российскую компанию или ИП по названию: кандидаты с ИНН из реестра МСП ФНС и локального пула Сверки. Расходует квоту как одна проверка (при успехе). Выбранный ИНН проверяется инструментом check_company.",
      inputSchema: z.object({
        name: z.string().min(2).max(120).describe("Название компании или ИП (можно без кавычек и орг-формы)"),
      }),
    },
    async ({ name }) => {
      if (!API_KEY) {
        return errorText(
          "Задайте ключ API в переменной окружения SVERKA_API_KEY — бесплатный ключ из личного кабинета https://sverka.store/account",
        );
      }
      let response: Response;
      try {
        response = await fetch(`${API_BASE}/api/v1/search?name=${encodeURIComponent(name)}`, {
          headers: { Authorization: `Bearer ${API_KEY}`, Accept: "application/json" },
          signal: AbortSignal.timeout(120_000),
        });
      } catch (error) {
        return errorText(`API не ответил: ${error instanceof Error ? error.message : "сетевая ошибка"}`);
      }
      const payload = (await response.json().catch(() => null)) as
        | { query?: string; results?: Array<{ inn: string; name: string | null; category: string | null; isActive: boolean | null; okvedCode: string | null }>; error?: string }
        | null;
      if (!payload) {
        return errorText(`API вернул не-JSON ответ (HTTP ${response.status}).`);
      }
      if (!response.ok) {
        return errorText(payload.error ?? `API ответил HTTP ${response.status}.`);
      }
      const results = payload.results ?? [];
      if (results.length === 0) {
        return textContent(
          `По запросу «${name}» кандидатов не найдено. Реестр МСП не содержит полный перечень всех организаций; проверка по точному ИНН работает независимо от поиска.`,
        );
      }
      const lines = [`Найдено кандидатов: ${results.length} (поиск: реестр МСП ФНС + пул Сверки).`, ""];
      for (const hit of results) {
        const flags: string[] = [];
        if (hit.category) flags.push(hit.category);
        if (hit.isActive === false) flags.push("исключена из реестра МСП");
        if (hit.okvedCode) flags.push(`ОКВЭД ${hit.okvedCode}`);
        lines.push(`- ${hit.inn} — ${hit.name ?? "название не указано"}${flags.length > 0 ? ` (${flags.join(", ")})` : ""}`);
      }
      lines.push("", "Проверка кандидата — инструментом check_company по ИНН. Веб-поиск с фильтрами: https://sverka.store/search?q=" + encodeURIComponent(payload.query ?? name));
      return textContent(lines.join("\n"));
    },
  );

  // Инструменты нишевой аналитики и действий по компании (SV-137): та же
  // обёртка публичного API, ключ и квота тарифа — как у check_company.
  const nicheTools = createNicheTools({ apiBase: API_BASE, apiKey: API_KEY });

  server.registerTool(
    "niche_stats",
    {
      description:
        "Нишевая аналитика реестра МСП по ОКВЭД (и региону): сколько активных компаний и ИП, разбивка по категориям МСП и госконтракты 44/223-ФЗ в деньгах. Данные — готовый ночной срез; history: true возвращает динамику по месяцам.",
      inputSchema: z.object({
        okved: z
          .string()
          .regex(/^\d{2}(\.\d{2})?$/, "Код ОКВЭД — XX.YY или XX, например 46.70 или 46")
          .describe("Код ОКВЭД ниши (XX.YY или XX)"),
        region: z
          .string()
          .min(2)
          .max(120)
          .optional()
          .describe("Регион: имя или slug (например, «Москва», «moskovskaya-oblast»); без него — вся страна"),
        history: z
          .boolean()
          .optional()
          .describe("Вернуть также динамику ниши по месяцам, если история уже накоплена"),
      }),
    },
    async ({ okved, region, history }) => nicheTools.nicheStats({ okved, region, history }),
  );

  server.registerTool(
    "request_official_extract",
    {
      description:
        "Запросить официальную выписку ЕГРЮЛ/ЕГРИП с подписью ФНС по ИНН: ИНН встаёт в ночную очередь выгрузки (готовность обычно на следующую ночь). Статус — инструментом get_official_extract_status; забрать файл можно на карточке компании sverka.store, войдя в аккаунт с ключом.",
      inputSchema: z.object({
        inn: z
          .string()
          .regex(/^\d{10,12}$/, "ИНН — 10 цифр (юрлицо) или 12 цифр (ИП)")
          .describe("ИНН организации (10 цифр) или ИП (12 цифр)"),
      }),
    },
    async ({ inn }) => nicheTools.requestOfficialExtract({ inn }),
  );

  server.registerTool(
    "get_official_extract_status",
    {
      description:
        "Статус официальной выписки ЕГРЮЛ/ЕГРИП по ИНН: файл готов (дата среза) / стоит в ночной очереди / ночная выгрузка не удалась (честная причина) / не запрашивали.",
      inputSchema: z.object({
        inn: z.string().regex(/^\d{10,12}$/).describe("ИНН организации или ИП"),
      }),
    },
    async ({ inn }) => nicheTools.getOfficialExtractStatus({ inn }),
  );

  server.registerTool(
    "watch_company",
    {
      description:
        "Отслеживание контрагента по ИНН: add — добавить в мониторинг (ночной дифф по ЕГРЮЛ, учредителям, ФССП, ЕРКНМ, арбитражу, РНП, ЕИС и санкционным спискам), remove — убрать, status — проверить. Добавление доступно на тарифах Pro и Business.",
      inputSchema: z.object({
        inn: z.string().regex(/^\d{10,12}$/).describe("ИНН организации или ИП"),
        action: z.enum(["add", "remove", "status"]).describe("Что сделать с ИНН в отслеживании"),
      }),
    },
    async ({ inn, action }) => nicheTools.watchCompany({ inn, action }),
  );

  return server;
}

serveStdio(createServer, {
  onerror: (error) => console.error("sverka-mcp error:", error),
});
console.error("sverka-mcp running on stdio");
