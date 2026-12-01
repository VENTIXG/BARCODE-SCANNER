import type { Sql } from '../db/sql.js';

export interface Actor {
  id: number | null;
  email: string;
  ip?: string;
}

export async function audit(t: Sql, actor: Actor | null, action: string, entityType?: string, entityId?: string | number, details?: unknown) {
  await t.run(
    'INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details, ip) VALUES (?, ?, ?, ?, ?::jsonb, ?)',
    actor?.id ?? null,
    action,
    entityType ?? null,
    entityId == null ? null : String(entityId),
    details === undefined ? null : JSON.stringify(details),
    actor?.ip ?? null,
  );
}
