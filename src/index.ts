import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";

// MCP-сервер «Сверки» (SV-46): проверка российских компаний по ИНН из открытых
// реестров. Обёртка публичного API https://sverka.store/api/v1/check (SV-45),
// ключ — бесплатный из личного кабинета sverka.store/account, 100 запросов в
// сутки. Источники данных: ЕГРЮЛ/ЕГРИП, реестр МСП, ГИР БО, ЕРКНМ, КАД,
// санкционные списки ООН/OFAC/Росфинмониторинга, ФССП, ЦБ, РНП, госконтракты
// ЕИС (данные проекта «ГосЗатраты», CC BY 4.0), товарные знаки, Федресурс.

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
  verdict: { level: string; label: string; summary: string; riskLevelText: string };
  sources: Record<string, ApiSourceResult>;
}

async function callCheckApi(
  inn: string,
): Promise<{ ok: true; report: ApiReport } | { ok: false; error: string }> {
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
        "Полные данные одного источника по ИНН из проверки check_company: факт целиком в JSON (например, периоды бухотчётности, список арбитражных дел или контрактов).",
      inputSchema: z.object({
        inn: z.string().regex(/^\d{10,12}$/).describe("ИНН организации или ИП"),
        source: z.enum(SOURCE_KEYS).describe("Какой источник выдать целиком"),
      }),
    },
    async ({ inn, source }) => {
      const result = await callCheckApi(inn);
      if (!result.ok) return errorText(result.error);
      const payload = result.report.sources[source];
      if (!payload) {
        return errorText(`Источник ${source} в отчёте по этому ИНН отсутствует.`);
      }
      return textContent(JSON.stringify(payload, null, 1));
    },
  );

  return server;
}

serveStdio(createServer, {
  onerror: (error) => console.error("sverka-mcp error:", error),
});
console.error("sverka-mcp running on stdio");
