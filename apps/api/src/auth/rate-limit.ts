import type pg from 'pg';

export async function consumePostgresRateLimit(
  pool: pg.Pool,
  key: string,
  maxTokens: number,
  windowMs: number,
): Promise<{ allowed: boolean; remaining: number }> {
  const nowMs = Date.now();
  const refillPerMs = maxTokens / windowMs;
  const expiresAt = new Date(nowMs + windowMs);

  await pool.query(
    `INSERT INTO rate_limit_buckets (key, tokens, last_refill_ms, expires_at)
     VALUES ($1, $2::double precision, $3::bigint, $4)
     ON CONFLICT (key) DO NOTHING`,
    [key, maxTokens, nowMs, expiresAt],
  );

  const upd = await pool.query<{ tokens: number }>(
    `UPDATE rate_limit_buckets
     SET tokens = LEAST(
           $2::double precision,
           tokens + GREATEST(0, ($3::bigint - last_refill_ms)) * $4::double precision
         ) - 1.0,
         last_refill_ms = $3::bigint,
         expires_at = $5
     WHERE key = $1
       AND LEAST(
         $2::double precision,
         tokens + GREATEST(0, ($3::bigint - last_refill_ms)) * $4::double precision
       ) >= 1.0
     RETURNING tokens`,
    [key, maxTokens, nowMs, refillPerMs, expiresAt],
  );

  if (upd.rowCount === 0) {
    return { allowed: false, remaining: 0 };
  }
  return { allowed: true, remaining: Math.floor(Number(upd.rows[0]?.tokens ?? 0)) };
}
