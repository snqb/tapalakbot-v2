import { tool } from 'ai'
import { z } from 'zod'

const bounds = {
  price_min: z.number().int().nonnegative().nullable().optional(),
  price_max: z.number().int().nonnegative().nullable().optional(),
  price_currency: z.string().nullable().optional(),
  city_id: z.number().int().nullable().optional(),
}
const search = z.object({
  user_want: z.string().min(1), queries: z.array(z.string().min(1)).min(1).max(3),
  ...bounds, rental_category: z.string().nullable().optional(), compare_by: z.array(z.string().min(1).max(80)).max(4).optional(),
  clear_budget: z.boolean().optional(), new_request: z.boolean(), continue_after_search: z.boolean().optional(),
})
const tracking = z.object({
  action: z.enum(['list', 'create', 'update', 'pause', 'resume', 'stop']), id: z.number().int().optional(),
  user_want: z.string().optional(), queries: z.array(z.string()).optional(), ...bounds,
  rental_category: z.string().nullable().optional(), minutes: z.number().int().positive().optional(), new_request: z.boolean().optional(),
})
const research = z.object({ query: z.string().min(1), user_want: z.string().min(1), new_request: z.boolean() })

export const tools = {
  refine_budget: tool({ description: 'Изменить или убрать только бюджет текущего поиска. Сохраняет точную модель товара, условия и варианты запроса. Возвращает новый каталог.', inputSchema: z.object({
    price_min: bounds.price_min, price_max: bounds.price_max, price_currency: bounds.price_currency,
    clear_budget: z.boolean().optional(), continue_after_search: z.boolean().optional(),
  }) }),
  search: tool({ description: 'Найти и проверить объявления по полной потребности. Обычный каталог завершает ход.', inputSchema: search }),
  reject_results: tool({ description: 'Записать явный отказ из текущего сообщения от видимых номеров.', inputSchema: z.object({
    quote: z.string().min(1), numbers: z.array(z.number().int().positive()).optional(), all_shown: z.boolean().optional(),
  }) }),
  tracking: tool({ description: 'Управлять принадлежащими пользователю подписками только по его просьбе.', inputSchema: tracking }),
  research: tool({ description: 'Исследовать источники для выбора и получить принадлежащие им excerpt ID.', inputSchema: research }),
  purchase_strategy: tool({ description: 'Сохранить обоснованную источниками стратегию и неизвестное.', inputSchema: z.object({
    summary: z.string(), evidence: z.array(z.string()), checks: z.array(z.string()), unknowns: z.array(z.string()),
  }) }),
  inspect_listings: tool({ description: 'Проверить фото 1–4 принадлежащих текущему поиску ID.', inputSchema: z.object({
    listing_ids: z.array(z.string()).min(1).max(4), focus: z.string().min(1),
  }) }),
  recommend_results: tool({ description: 'Предложить 1–3 принятые карточки. Только ID из accepted, не из photoCandidates. evidence — только ID фрагментов research (r1e1); для фактов объявления и фото передай []. Привяжи все факты об объявлении к reason, действия к checks. После успеха карточки с объяснениями будут показаны автоматически.', inputSchema: z.object({
    recommendations: z.array(z.object({ listing_id: z.string(), reason: z.string(), evidence: z.array(z.string()), checks: z.array(z.string()) })).min(1).max(3),
  }) }),
}
export type ToolName = keyof typeof tools

// Presentation metadata must never invalidate a valid tool call or require a repair round.
const caption = { topic_name: z.string().optional().catch(undefined) }
export const topicTools = {
  ...tools,
  search: { ...tools.search, inputSchema: search.extend(caption) },
  research: { ...tools.research, inputSchema: research.extend(caption) },
  tracking: { ...tools.tracking, inputSchema: tracking.extend(caption) },
}
