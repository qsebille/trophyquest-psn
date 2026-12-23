import {Pool} from "pg";
import {emitMetrics} from "./utils/metrics";
import {getMandatoryParam} from "./config/get-mandatory-param";
import {insertFailureMetadata, insertSuccessMetadata} from "./postgres/trophyquest-metadata-insert";
import {recordRefreshFailure, RefreshCandidate, selectPlayers} from "./postgres/trophyquest-player-select";
import {buildPostgresPool} from "./postgres/utils/pool";
import {authenticate, handleTokenRejection} from "./psn/auth";
import {synchronizePlayer} from "./trophyquest/player-sync";

const lambdaName = "psn-refresher";

function readInteger(name: string, value: string, minimum: number) {
    const result = Number(value);
    if (!/^\d+$/.test(value) || !Number.isInteger(result) || result < minimum || result > 2_147_483_647) {
        throw new Error(`${name} must be an integer of at least ${minimum}`);
    }
    return result;
}

export async function refreshBatch(
    pool: Pool,
    players: RefreshCandidate[],
    reconciliationLimit: number,
    {authorize = authenticate, sync = synchronizePlayer, recordFailure = recordRefreshFailure} = {},
) {
    const counts = {
        PlayersSelected: players.length,
        PlayersRefreshed: 0,
        PlayersSkipped: 0,
        PlayersFailed: 0,
        ReconciliationsSucceeded: 0,
        ReconciliationsSkipped: 0,
        ReconciliationsFailed: 0,
    };
    let authenticated = false;
    try {
        if (!players.length) return;
        const auth = await authorize(lambdaName);
        authenticated = true;
        let reconciliationBudget = reconciliationLimit;
        for (const player of players) {
            const reconcile = player.reconciliationDue && reconciliationBudget > 0;
            if (reconcile) reconciliationBudget--;
            try {
                const deletedLinks = await sync(pool, auth, player.pseudo, reconcile ? "reconcile" : "incremental", player);
                if (deletedLinks === null) {
                    counts.PlayersSkipped++;
                    if (reconcile) counts.ReconciliationsSkipped++;
                    console.info(`PSN refresh skipped for ${player.id}: player changed concurrently`);
                } else {
                    counts.PlayersRefreshed++;
                    if (!reconcile) continue;
                    counts.ReconciliationsSucceeded++;
                    console.info(`PSN reconciliation succeeded for ${player.id}: ${deletedLinks} links removed`);
                }
            } catch (error) {
                await handleTokenRejection(auth, error);
                console.error(`PSN ${reconcile ? "reconciliation" : "refresh"} failed for ${player.id}`);
                counts.PlayersFailed++;
                if (reconcile) counts.ReconciliationsFailed++;
                try {
                    await recordFailure(pool, player, reconcile);
                } catch (recordError) {
                    console.error(`Could not record the failed attempt for ${player.id}`, recordError);
                }
            }
        }
        if (counts.PlayersFailed > 0) {
            throw new Error(`${counts.PlayersFailed} PSN player refreshes failed`);
        }
    } finally {
        let oldest = -1;
        for (const {ageSeconds} of players) {
            if (ageSeconds !== null && Number.isFinite(ageSeconds)) oldest = Math.max(oldest, ageSeconds);
        }
        const outcome = !players.length ? "EmptyBatch" : !authenticated ? "AuthenticationFailed"
            : counts.PlayersFailed ? "PlayerFailures" : counts.PlayersRefreshed ? "Refreshed" : "AllSkipped";
        emitMetrics(lambdaName, outcome, {
            ...counts,
            EmptyBatch: Number(!players.length),
            ...(oldest >= 0 && {OldestEligiblePlayerAgeSeconds: oldest}),
        }, {OldestEligiblePlayerAgeSeconds: "Seconds"});
    }
}

async function runRefresher(): Promise<void> {
    const startTime = Date.now();
    console.info("🟢 PSN Refresher: Start");

    try {
        const playerLimit = readInteger("PLAYER_LIMIT", getMandatoryParam("PLAYER_LIMIT"), 1);
        const reconciliationInterval = readInteger("RECONCILIATION_INTERVAL_DAYS", process.env.RECONCILIATION_INTERVAL_DAYS ?? "7", 1);
        const reconciliationLimit = readInteger("RECONCILIATION_PLAYER_LIMIT", process.env.RECONCILIATION_PLAYER_LIMIT ?? "1", 0);
        const pool = buildPostgresPool();
        try {
            const players = await selectPlayers(pool, playerLimit, reconciliationInterval);
            await refreshBatch(pool, players, reconciliationLimit);
        } finally {
            await pool.end();
        }

        await insertSuccessMetadata(lambdaName, Date.now() - startTime);
        console.info("✅ PSN Refresher: Success");
    } catch (err) {
        await insertFailureMetadata(lambdaName, String(err));
        throw err;
    }
}

export const handler = async (): Promise<void> => {
    await runRefresher();
};

if (!process.env.AWS_LAMBDA_FUNCTION_NAME) {
    const {config} = await import("dotenv");
    config();
    runRefresher().catch((e) => {
        console.error(e);
        process.exitCode = 1;
    });
}
