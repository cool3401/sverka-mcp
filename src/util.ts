// Чистые помощники MCP-сервера (SV-134): без зависимостей и импортов, чтобы
// их можно было проверять юнит-тестами из корневого каталога репозитория
// (mcp/ исключён из корневого tsconfig — п.76 памяти деплоя).

// Кэш проверки в сеансе: check_company + несколько get_source по одной
// компании = ОДНО списание квоты вместо одного на каждый инструмент.
// Живёт только в памяти процесса (stdio-сеанс), TTL и ёмкость малые.
export class ReportCache<T> {
  private entries = new Map<string, { value: T; at: number }>();

  constructor(
    private readonly ttlMs: number,
    private readonly capacity = 50,
  ) {}

  get(key: string): T | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (Date.now() - entry.at > this.ttlMs) {
      this.entries.delete(key);
      return null;
    }
    // Свежий доступ продлевает жизнь записи (LRU-порядок в Map).
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T): void {
    this.entries.delete(key);
    this.entries.set(key, { value, at: Date.now() });
    while (this.entries.size > this.capacity) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }
}

export interface TruncationOutcome {
  payload: unknown;
  // Сколько массивов пришлось срезать — вызывающий добавит пометку в текст.
  truncatedArrays: number;
}

// Срезает длинные массивы в JSON-источнике до топ-N записей: контекст
// нейросети не резиновый, а get_source по арбитражу может отдать сотни дел.
// В конец каждого срезанного массива добавляется честная пометка
// «… показано N из M». Остальная структура сохраняется дословно.
export function truncateSourcePayload(value: unknown, limit: number, depth = 0): TruncationOutcome {
  if (depth > 8) return { payload: value, truncatedArrays: 0 };

  if (Array.isArray(value)) {
    if (value.length > limit) {
      const sliced = value
        .slice(0, limit)
        .map((item) => truncateSourcePayload(item, limit, depth + 1).payload);
      sliced.push(`… показано ${limit} из ${value.length}`);
      return { payload: sliced, truncatedArrays: 1 };
    }
    let count = 0;
    const mapped = value.map((item) => {
      const outcome = truncateSourcePayload(item, limit, depth + 1);
      count += outcome.truncatedArrays;
      return outcome.payload;
    });
    return { payload: mapped, truncatedArrays: count };
  }

  if (value !== null && typeof value === "object") {
    let count = 0;
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      const outcome = truncateSourcePayload(item, limit, depth + 1);
      count += outcome.truncatedArrays;
      out[key] = outcome.payload;
    }
    return { payload: out, truncatedArrays: count };
  }

  return { payload: value, truncatedArrays: 0 };
}
