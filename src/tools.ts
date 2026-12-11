// Обёртки MCP-инструментов нишевой аналитики и действий по компании (SV-137):
// niche_stats, request_official_extract, get_official_extract_status,
// watch_company. Файл сознательно без импортов SDK, сетевой слой — только
// инъектимый fetch: юнит-тесты корневого репозитория гоняют их на моках
// (mcp/ исключён из корневого tsconfig, п.76 памяти деплоя; тот же приём,
// что mcp/src/util.ts SV-134).

import { ReportCache } from "./util.js";

export type ApiFetch = (
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  },
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

export interface ApiToolConfig {
  apiBase: string;
  apiKey: string;
  /** Подменяется в тестах; в бою — глобальный fetch. */
  fetchImpl?: ApiFetch;
}

// type-alias, а не interface: колбэк registerTool у SDK ожидает результат с
// индексной подписью {[x: string]: unknown} — у type-alias она неявная,
// у interface нет (иначе tsc бракует возврат обёртки).
export type ToolTextResult = {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
};

const KEY_MISSING_ERROR =
  "Не задан ключ API. Получите бесплатный ключ в личном кабинете https://sverka.store/account и укажите его в переменной окружения SVERKA_API_KEY при настройке сервера.";
const REQUEST_TIMEOUT_MS = 120_000;

export function textResult(text: string): ToolTextResult {
  return { content: [{ type: "text", text }] };
}

export function errorResult(text: string): ToolTextResult {
  return { ...textResult(text), isError: true };
}

type ApiOutcome = { ok: true; payload: Record<string, unknown> } | { ok: false; error: string };

async function callApiJson(
  config: ApiToolConfig,
  path: string,
  init: { method?: string; body?: string } = {},
): Promise<ApiOutcome> {
  if (!config.apiKey) return { ok: false, error: KEY_MISSING_ERROR };
  try {
    const response = await (config.fetchImpl ?? fetch)(`${config.apiBase}${path}`, {
      method: init.method ?? "GET",
      headers: { Authorization: `Bearer ${config.apiKey}`, Accept: "application/json" },
      ...(init.body ? { body: init.body } : {}),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (!payload) {
      return { ok: false, error: `API вернул не-JSON ответ (HTTP ${response.status}).` };
    }
    if (!response.ok) {
      const message = typeof payload.error === "string" ? payload.error : undefined;
      return { ok: false, error: message ?? `API ответил HTTP ${response.status}.` };
    }
    return { ok: true, payload };
  } catch (error) {
    return { ok: false, error: `API не ответил: ${error instanceof Error ? error.message : "сетевая ошибка"}` };
  }
}

// --- Форматирование (чистые функции, покрыты тестами) ---------------------------

function plural(count: number, one: string, few: string, many: string): string {
  const mod100 = count % 100;
  const mod10 = count % 10;
  if (mod100 >= 11 && mod100 <= 14) return many;
  if (mod10 === 1) return one;
  if (mod10 >= 2 && mod10 <= 4) return few;
  return many;
}

/** Копейки → компактная сумма в рублях: «1,23 млрд ₽», «12,5 млн ₽», «12 300 ₽». */
export function formatRubFromKopecks(kopecks: number): string {
  const rub = kopecks / 100;
  const compact = (value: number, unit: string): string => {
    const rounded = value >= 100 ? Math.round(value) : Math.round(value * 100) / 100;
    const text = rounded.toLocaleString("ru-RU", { maximumFractionDigits: 2 });
    return `${text} ${unit}`;
  };
  if (rub >= 1_000_000_000) return `${compact(rub / 1_000_000_000, "млрд")} ₽`;
  if (rub >= 1_000_000) return `${compact(rub / 1_000_000, "млн")} ₽`;
  if (rub >= 100_000) return `${compact(rub / 1_000, "тыс")} ₽`;
  return `${Math.round(rub).toLocaleString("ru-RU")} ₽`;
}

const numberRu = (value: number): string => value.toLocaleString("ru-RU");

const HONEST_BOUNDARY_NOTE =
  "Плотность предложения ≠ выгодность ниши: частный спрос (поиск, маркетплейсы) этими данными не покрыт.";

interface NicheStatsPayload {
  asOf?: string;
  okved?: string;
  okvedName?: string | null;
  region?: string | null;
  stats?: Partial<{
    activeTotal: number;
    ulCount: number;
    ipCount: number;
    catMicro: number;
    catSmall: number;
    catMedium: number;
    sschrKnownCount: number;
    contractsCount: number;
    contractsSumKopecks: number;
  }>;
  regions?: Array<{ region?: string; activeTotal?: number; contractsCount?: number; contractsSumKopecks?: number }>;
  history?: Array<{ asOf?: string; activeTotal?: number; contractsCount?: number; contractsSumKopecks?: number }>;
}

function describeStatsLines(stats: NicheStatsPayload["stats"]): string[] {
  if (!stats) return ["— данных нет"];
  return [
    `активных ${numberRu(stats.activeTotal ?? 0)} (ЮЛ ${numberRu(stats.ulCount ?? 0)}, ИП ${numberRu(stats.ipCount ?? 0)})`,
    `категории МСП: ${numberRu(stats.catMicro ?? 0)} микро, ${numberRu(stats.catSmall ?? 0)} малых, ${numberRu(stats.catMedium ?? 0)} средних`,
    `ССЧР известна у ${numberRu(stats.sschrKnownCount ?? 0)}`,
    `госконтракты 44/223-ФЗ: ${numberRu(stats.contractsCount ?? 0)} ${plural(stats.contractsCount ?? 0, "контракт", "контракта", "контрактов")} на ${formatRubFromKopecks(stats.contractsSumKopecks ?? 0)}`,
  ];
}

/** Человекочитаемая выдача инструмента niche_stats из JSON-ответа API. */
export function formatNicheStatsText(payload: NicheStatsPayload): string {
  const okvedTitle = payload.okvedName ? `ОКВЭД ${payload.okved} «${payload.okvedName}»` : `ОКВЭД ${payload.okved}`;
  const where = payload.region ? `регион «${payload.region}»` : "по всей России";
  const lines = [`${okvedTitle} — срез на ${payload.asOf ?? "?"}, ${where}`, ""];
  lines.push(...describeStatsLines(payload.stats).map((line) => `- ${line}`));
  lines.push("", HONEST_BOUNDARY_NOTE);

  const regions = payload.regions ?? [];
  if (regions.length > 0) {
    lines.push("", `Топ регионов (${regions.length}):`);
    for (const item of regions) {
      lines.push(
        `- ${item.region ?? "—"}: ${numberRu(item.activeTotal ?? 0)} активных, контрактов ${numberRu(item.contractsCount ?? 0)} на ${formatRubFromKopecks(item.contractsSumKopecks ?? 0)}`,
      );
    }
  }

  const history = payload.history ?? [];
  if (history.length > 0) {
    lines.push("", `Динамика по месяцам (${history.length}):`);
    for (const item of history) {
      lines.push(
        `- ${item.asOf ?? "—"}: ${numberRu(item.activeTotal ?? 0)} активных, контрактов ${numberRu(item.contractsCount ?? 0)} на ${formatRubFromKopecks(item.contractsSumKopecks ?? 0)}`,
      );
    }
  }
  return lines.join("\n");
}

interface OfficialExtractPayload {
  inn?: string;
  status?: string;
  extractDate?: string;
  alreadyQueued?: boolean;
  error?: string;
  download?: { url?: string; note?: string };
}

const EXTRACT_STATUS_TEXT: Record<string, string> = {
  done: "файл готов",
  queued: "стоит в ночной очереди выгрузки ФНС",
  failed: "ночная выгрузка не удалась",
  not_requested: "выписку ещё не запрашивали — инструментом request_official_extract",
};

/** Человекочитаемая выдача request_official_extract / get_official_extract_status. */
export function formatOfficialExtractText(payload: OfficialExtractPayload): string {
  const inn = payload.inn ?? "—";
  const status = typeof payload.status === "string" ? payload.status : "unknown";
  const known = EXTRACT_STATUS_TEXT[status];
  const lines = [`Официальная выписка ФНС по ИНН ${inn}: ${known ?? `статус ${status}`}.`];
  if (status === "done" && payload.extractDate) {
    lines.push(`Дата ночного среза: ${payload.extractDate}.`);
  }
  if (status === "failed" && payload.error) {
    lines.push(`Причина: ${payload.error}.`);
  }
  if (status === "queued" && payload.alreadyQueued) {
    lines.push("Этот ИНН уже стоял в очереди — повторный запрос не создаёт дубль.");
  }
  if (payload.download?.url) {
    lines.push(`Забрать: ${payload.download.url}${payload.download.note ? ` — ${payload.download.note}` : ""}.`);
  }
  if (status === "queued" || status === "not_requested") {
    lines.push("Готовность проверяется повторным запросом статуса (выгрузка идёт ночью).");
  }
  return lines.join(" ");
}

interface WatchPayload {
  inn?: string;
  action?: string;
  watched?: boolean;
  addedAt?: string | null;
  limit?: number;
  alreadyWatched?: boolean;
  removed?: boolean;
  error?: string;
}

/** Человекочитаемая выдача watch_company из JSON-ответа API. */
export function formatWatchText(payload: WatchPayload): string {
  const inn = payload.inn ?? "—";
  const lines: string[] = [];
  if (payload.action === "add") {
    if (payload.watched) {
      const slot = typeof payload.limit === "number" ? ` (лимит ${payload.limit})` : "";
      const when = payload.addedAt ? `, добавлен ${payload.addedAt.slice(0, 10)}` : "";
      lines.push(`ИНН ${inn} — в отслеживании${slot}${when}.`);
    } else if (payload.error) {
      lines.push(`ИНН ${inn} не добавлен: ${payload.error}`);
    }
  } else if (payload.action === "remove") {
    lines.push(
      payload.removed
        ? `ИНН ${inn} убран из отслеживания.`
        : `ИНН ${inn} не найден в отслеживании — убрать нечего.`,
    );
  } else {
    // status
    lines.push(
      payload.watched
        ? `ИНН ${inn} отслеживается${payload.addedAt ? ` с ${payload.addedAt.slice(0, 10)}` : ""}.`
        : `ИНН ${inn} не отслеживается. Добавление — action: "add".`,
    );
    if (typeof payload.limit === "number") {
      lines.push(`Лимит отслеживания на вашем тарифе: ${payload.limit}.`);
    }
  }
  if (payload.watched) {
    lines.push(
      "Ночной дифф замечает изменения: реквизиты ЕГРЮЛ, учредители, ФССП, ЕРКНМ, арбитраж, РНП, госконтракты ЕИС, санкционные списки.",
    );
  }
  return lines.join(" ");
}

// --- Инструменты ---------------------------------------------------------------

const NICHE_CACHE_TTL_MS = 10 * 60 * 1000;

export interface NicheStatsInput {
  okved: string;
  region?: string;
  history?: boolean;
}

export interface OfficialExtractInput {
  inn: string;
}

export interface WatchCompanyInput {
  inn: string;
  action: "add" | "remove" | "status";
}

/**
 Фабрика инструментов SV-137: кэш сеанса niche_stats живёт в замыкании
 одного stdio-процесса — тот же приём, что ReportCache проверки (SV-134).
 Создаётся один раз в index.ts.
 */
export function createNicheTools(config: ApiToolConfig) {
  // Повторное обращение к той же нише в течение 10 минут не тратит квоту
  // второй раз: срез ночной, данные за день не меняются.
  const nicheCache = new ReportCache<ToolTextResult>(NICHE_CACHE_TTL_MS, 50);

  async function nicheStats(input: NicheStatsInput): Promise<ToolTextResult> {
    const params = new URLSearchParams({ okved: input.okved });
    if (input.region) params.set("region", input.region);
    if (input.history) params.set("history", "1");
    const cacheKey = `${input.okved}|${input.region ?? ""}|${input.history ? 1 : 0}`;
    const cached = nicheCache.get(cacheKey);
    if (cached) return cached;
    const outcome = await callApiJson(config, `/api/v1/niche-stats?${params.toString()}`);
    if (!outcome.ok) return errorResult(outcome.error);
    const result = textResult(formatNicheStatsText(outcome.payload as NicheStatsPayload));
    nicheCache.set(cacheKey, result);
    return result;
  }

  async function requestOfficialExtract(input: OfficialExtractInput): Promise<ToolTextResult> {
    const outcome = await callApiJson(config, "/api/v1/egrul-official", {
      method: "POST",
      body: JSON.stringify({ inn: input.inn }),
    });
    if (!outcome.ok) return errorResult(outcome.error);
    return textResult(formatOfficialExtractText(outcome.payload as OfficialExtractPayload));
  }

  async function getOfficialExtractStatus(input: OfficialExtractInput): Promise<ToolTextResult> {
    const outcome = await callApiJson(config, `/api/v1/egrul-official?inn=${encodeURIComponent(input.inn)}`);
    if (!outcome.ok) return errorResult(outcome.error);
    return textResult(formatOfficialExtractText(outcome.payload as OfficialExtractPayload));
  }

  async function watchCompany(input: WatchCompanyInput): Promise<ToolTextResult> {
    const outcome = await callApiJson(config, "/api/v1/watch", {
      method: "POST",
      body: JSON.stringify({ inn: input.inn, action: input.action }),
    });
    if (!outcome.ok) return errorResult(outcome.error);
    return textResult(formatWatchText(outcome.payload as WatchPayload));
  }

  return { nicheStats, requestOfficialExtract, getOfficialExtractStatus, watchCompany };
}

export type NicheTools = ReturnType<typeof createNicheTools>;
