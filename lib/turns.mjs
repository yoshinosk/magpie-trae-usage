// One turn of Trae's chat_turn table, as the usage ledger wants it. Only
// token counts, timestamps, model and session names are read.

import { columnsOf } from "./sqlite.mjs";
import { epochSeconds, spanMs } from "./time.mjs";

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

// readTurns lists each non-deleted turn with a positive token count. cache_read
// and cache_write stay null when the field is absent, so the caller can say
// "cache not reported" instead of calling it a miss.
export function readTurns(db, { includeDeleted = true } = {}) {
  const cols = columnsOf(db, "chat_turn");
  if (!cols.size) return [];
  const live = !includeDeleted && cols.has("deleted_at") ? "AND COALESCE(deleted_at,0)=0" : "";
  const status = cols.has("turn_status") ? "COALESCE(turn_status,'')" : "''";
  const agent = cols.has("agent_type") ? "COALESCE(NULLIF(agent_type,''),'unknown')" : "'unknown'";
  const updated = cols.has("updated_at") ? "COALESCE(updated_at, created_at)" : "created_at";
  const reply = cols.has("reply_to_message_id") ? "reply_to_message_id" : "''";
  const sql = `
    SELECT id AS id,
           turn_id AS turn_id,
           session_id AS session,
           ${reply} AS reply,
           created_at AS at,
           ${updated} AS updated,
           ${agent} AS agent,
           ${status} AS turn_status,
           CAST(json_extract(context,'$.token_usage.prompt_tokens') AS INTEGER) AS prompt,
           CAST(json_extract(context,'$.token_usage.completion_tokens') AS INTEGER) AS completion,
           CAST(json_extract(context,'$.token_usage.total_tokens') AS INTEGER) AS total,
           CAST(json_extract(context,'$.token_usage.reasoning_tokens') AS INTEGER) AS reasoning,
           CAST(json_extract(context,'$.token_usage.cache_read_input_tokens') AS INTEGER) AS cache_read,
           CAST(json_extract(context,'$.token_usage.cache_creation_input_tokens') AS INTEGER) AS cache_write,
           COALESCE(
             NULLIF(json_extract(context,'$.persist_user_message_context.model_info.display_model_name'),''),
             NULLIF(json_extract(context,'$.persist_user_message_context.model_info.config_name'),''),
             ''
           ) AS model,
           COALESCE(NULLIF(json_extract(context,'$.persist_user_message_context.model_info.config_name'),''),'') AS model_id,
           COALESCE(
             NULLIF(json_extract(context,'$.persist_user_message_context.model_info.reasoning_effort_level'),''),
             NULLIF(json_extract(context,'$.reasoning_effort'),''),
             ''
           ) AS effort,
           json_extract(context,'$.chat_start_time') AS started,
           json_extract(context,'$.chat_end_time') AS ended
    FROM chat_turn
    WHERE context IS NOT NULL
      AND json_valid(context)
      ${live}
    ORDER BY created_at ASC, id ASC
  `;
  return db.prepare(sql).all().map((r) => {
    const prompt = num(r.prompt);
    const completion = num(r.completion);
    // Keep the reported total separate from the fallback: a turn with a
    // reported total tells us whether its prompt already contains the cache
    // counts (total = prompt + completion) or carries them on the side.
    const reportedTotal = r.total == null ? 0 : num(r.total);
    const total = reportedTotal || prompt + completion;
    const at = epochSeconds(r.at);
    const updated = epochSeconds(r.updated);
    return {
      id: Number(r.id) || 0,
      turnId: String(r.turn_id || ""),
      session: String(r.session || ""),
      reply: String(r.reply || ""),
      at,
      updated,
      agentType: String(r.agent || "unknown"),
      turnStatus: String(r.turn_status || ""),
      prompt,
      completion,
      total,
      totalReported: reportedTotal > 0,
      reportedTotal,
      reasoning: num(r.reasoning),
      cacheRead: r.cache_read === null || r.cache_read === undefined ? null : num(r.cache_read),
      cacheWrite: r.cache_write === null || r.cache_write === undefined ? null : num(r.cache_write),
      model: String(r.model || "unknown"),
      modelId: String(r.model_id || ""),
      effort: String(r.effort || ""),
      ms: spanMs(r.started, r.ended, updated - at),
    };
  }).filter((r) => r.total > 0);
}
