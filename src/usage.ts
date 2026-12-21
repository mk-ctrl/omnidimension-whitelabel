import type { FastifyBaseLogger } from 'fastify';
import type { AppConfig } from './config.js';
import type { DbClient } from './db/client.js';
import { omniRequest } from './omnidimension/request.js';

// Deducts minutes for finished web calls. The length comes from OmniDimension's call logs,
// never from the browser, so a customer cannot report a shorter call.

interface CallLog {
  call_status: string;
  call_duration_in_seconds: number;
  call_request_id?: { id: number } | false;
}

const FINISHED = ['completed', 'busy', 'failed', 'no-answer'];
const CHECK_EVERY_MS = 5_000;

export function createUsageSync(deps: { db: DbClient; config: AppConfig }) {
  const lastCheck = new Map<number, number>(); // agent id -> time, so polling pages stay cheap

  /** Charges any finished calls that have not been charged yet. All customers if no orgId. */
  return async function syncUsage(log: FastifyBaseLogger, orgId?: string) {
    if (!deps.config.OMNIDIMENSION_API_KEY) return;

    // A session that never connects gets no log, so stop looking after a day.
    const { rows } = await deps.db.query<{ session_id: string; org_id: string; agent_id: number }>(
      `SELECT session_id, org_id, agent_id FROM agent_calls
       WHERE seconds IS NULL AND created_at > NOW() - INTERVAL '1 day' AND ($1::text IS NULL OR org_id = $1)`,
      [orgId ?? null],
    );

    for (const agentId of new Set(rows.map((r) => r.agent_id))) {
      if (Date.now() - (lastCheck.get(agentId) ?? 0) < CHECK_EVERY_MS) continue;
      lastCheck.set(agentId, Date.now());

      try {
        const { call_log_data } = await omniRequest<{ call_log_data: CallLog[] }>(
          deps.config,
          `/calls/logs?agentid=${agentId}&pagesize=50&include_details=false`,
        );
        for (const call of rows.filter((r) => r.agent_id === agentId)) {
          const found = call_log_data.find(
            (entry) => entry.call_request_id && String(entry.call_request_id.id) === call.session_id,
          );
          if (found && FINISHED.includes(found.call_status)) {
            await charge(call.session_id, call.org_id, found.call_duration_in_seconds);
          }
        }
      } catch (err) {
        log.error(err, 'Could not read call usage; will try again');
      }
    }
  };

  async function charge(sessionId: string, orgId: string, seconds: number) {
    await deps.db.transaction(async (tx) => {
      // Only the first writer sets the length, so a call is never charged twice.
      const claimed = await tx.query(
        'UPDATE agent_calls SET seconds = $1 WHERE session_id = $2 AND seconds IS NULL RETURNING session_id',
        [Math.round(seconds), sessionId],
      );
      if (claimed.rows.length === 0) return;
      await tx.query(
        'UPDATE organizations SET minutes_balance = GREATEST(0, minutes_balance - $1::numeric) WHERE id = $2',
        [(Math.round(seconds) / 60).toFixed(2), orgId],
      );
    });
  }
}

export type SyncUsage = ReturnType<typeof createUsageSync>;
