import {Pool} from "pg";
import {PlayerAccessError} from "../psn/player-access-error";

// Lambda can retry an asynchronous invocation twice after the initial attempt.
export const MAX_ATTEMPTS = 3;

export async function processPlayerImport(
    pool: Pool,
    requestId: string,
    importPlayer: (onlineId: string) => Promise<string>,
): Promise<void> {
    const client = await pool.connect();
    try {
        const lock = await client.query<{ acquired: boolean }>(`
            SELECT pg_try_advisory_lock(hashtextextended('player-import:' || $1, 0)) AS acquired
        `, [requestId]);
        if (!lock.rows[0].acquired) return;

        const request = await client.query<{ online_id: string; attempts: number }>(`
            UPDATE app.player_import
            SET attempts = attempts + 1
            WHERE id = $1
              AND status = 'PENDING'
              AND expires_at > now()
            RETURNING online_id, attempts
        `, [requestId]);
        const pending = request.rows[0];
        if (!pending) return;

        try {
            const playerId = await importPlayer(pending.online_id);
            await client.query(`
                UPDATE app.player_import
                SET status    = 'SUCCEEDED',
                    player_id = $2
                WHERE id = $1
                  AND status = 'PENDING'
            `, [requestId, playerId]);
        } catch (error) {
            if (error instanceof PlayerAccessError) {
                await client.query(`
                    UPDATE app.player_import
                    SET status = $2
                    WHERE id = $1
                      AND status = 'PENDING'
                `, [requestId, error.status]);
                return;
            }
            if (pending.attempts >= MAX_ATTEMPTS) {
                await client.query(`
                    UPDATE app.player_import
                    SET status = 'FAILED'
                    WHERE id = $1
                      AND status = 'PENDING'
                `, [requestId]);
            }
            throw error;
        }
    } finally {
        // Close the session to release its advisory lock even after a query error.
        client.release(true);
    }
}
