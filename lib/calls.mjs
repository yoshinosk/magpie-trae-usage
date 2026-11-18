// One model call of a Trae turn, as the usage ledger wants it.
//
// Trae's `chat_turn` keeps only the turn's *last* call token count: the
// context of a long agent turn is sent again for every tool call, so a turn
// with 12 calls shows one call's tokens there, not twelve. `server_history_info`
// keeps every call, with the provider's exact prompt/output/cache counts in
// `extra_info` when Trae has them. That table is what this reads.
//
// Only token counts, timestamps, model names and ids are returned. `extra_info`
// also holds workspace paths; they are parsed for the token/model keys and
// never kept.

import { columnsOf, tableExists } from "./sqlite.mjs";
import { epochSeconds } from "./time.mjs";

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

function obj(raw) {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

// readCalls lists Trae's own model calls. `source = 'llm_default'` is an LLM
// request; the other sources are tool results and context items, whose
// token_usage is usually zero and is not an API call.
export function readCalls(db, { includeDeleted = true } = {}) {
  if (!tableExists(db, "server_history_info")) return [];
  const cols = columnsOf(db, "server_history_info");
  if (!cols.size) return [];
  const pick = (name, fallback) => (cols.has(name) ? name : fallback);
  const live = !includeDeleted && cols.has("is_deleted") ? "AND COALESCE(is_deleted,0)=0" : "";
  const source = cols.has("source") ? "AND source='llm_default'" : "";
  const extra = pick("extra_info", "NULL");
  const sql = `
    SELECT ${pick("history_id", "rowid")} AS id,
           ${pick("conversation_id", "''")} AS session,
           ${pick("session_id", "''")} AS reply,
           ${pick("token_usage", "0")} AS total,
           ${pick("item_token_usage", "0")} AS item,
           ${pick("created_at", "0")} AS at,
           ${pick("agent_type", "''")} AS agent_type,
           ${extra} AS extra_info
    FROM server_history_info
    WHERE (COALESCE(${pick("token_usage", "0")},0) > 0
      OR CASE WHEN json_valid(${extra}) THEN CAST(json_extract(${extra},'$.exact_total_tokens_v1') AS REAL) ELSE 0 END > 0)
      ${source}
      ${live}
    ORDER BY ${cols.has("created_at") ? "created_at" : "rowid"} ASC, ${pick("history_id", "rowid")} ASC
  `;
  return db.prepare(sql).all().map((r) => {
    const x = obj(r.extra_info);
    const exactPrompt = x.exact_prompt_tokens_v1 == null ? null : num(x.exact_prompt_tokens_v1);
    const exactOut = x.exact_output_tokens_v1 == null ? null : num(x.exact_output_tokens_v1);
    const exactTotal = x.exact_total_tokens_v1 == null ? null : num(x.exact_total_tokens_v1);
    const exactCache = x.exact_cache_read_input_tokens_v1 == null ? null : num(x.exact_cache_read_input_tokens_v1);
    const exactCacheWrite = x.exact_cache_creation_input_tokens_v1 == null && x.exact_cache_write_input_tokens_v1 == null
      ? null
      : num(x.exact_cache_creation_input_tokens_v1 ?? x.exact_cache_write_input_tokens_v1);
    const model = String(x.config_name || x.auto_router_model_name_v1 || "unknown");
    return {
      id: String(r.id || ""),
      session: String(r.session || ""),
      reply: String(r.reply || ""),
      at: epochSeconds(r.at),
      agentType: String(r.agent_type || "unknown"),
      model,
      total: num(r.total),
      exactTotal,
      item: num(r.item),
      prompt: exactPrompt,
      out: exactOut,
      reasoning: x.exact_reasoning_tokens_v1 == null ? null : num(x.exact_reasoning_tokens_v1),
      cacheRead: exactCache,
      cacheWrite: exactCacheWrite,
    };
  }).filter((r) => r.total > 0 || r.exactTotal > 0);
}
