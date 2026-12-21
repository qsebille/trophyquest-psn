import {setTimeout as delay} from "node:timers/promises";
import {parseArgs} from "node:util";
import {getMandatoryParam} from "./config/get-mandatory-param.js";
import {getNpsso} from "./config/npsso";
import {insertFailureMetadata, insertSuccessMetadata} from "./postgres/trophyquest-metadata-insert";
import {buildPostgresPool} from "./postgres/utils/pool";
import {getAuthorizationPayload} from "./psn/auth";
import {PlayerAccessError} from "./psn/player-access-error";
import {MAX_ATTEMPTS, processPlayerImport} from "./trophyquest/player-import";
import {importNewPlayer, synchronizePlayer} from "./trophyquest/player-sync";

const lambdaName = "psn-fetcher";

// Keep the import status without passing raw PSN responses to logs or metadata.
function reportImportFailure(error: unknown): never {
    if (error instanceof PlayerAccessError) {
        throw new PlayerAccessError(error.status, error.status);
    }
    throw new Error("PSN player import failed");
}

async function runFetcher(profileName?: string, requestId?: string): Promise<void> {
    const startTime = Date.now();
    console.info("🟢 PSN Fetcher: Start");

    try {
        const pool = buildPostgresPool();
        try {
            if (requestId) {
                await processPlayerImport(pool, requestId, async onlineId => {
                    const auth = await getAuthorizationPayload(await getNpsso());
                    return importNewPlayer(pool, auth, onlineId).catch(reportImportFailure);
                });
            } else {
                profileName = profileName || getMandatoryParam("PROFILE_NAME");
                console.info(`Fetching all PSN data for profile ${profileName}`);
                const auth = await getAuthorizationPayload(await getNpsso());
                const result = await synchronizePlayer(pool, auth, profileName, "import")
                    .catch(reportImportFailure);
                if (result === null) {
                    throw new Error("The player changed during the PSN import. Retry the import.");
                }
            }
        } finally {
            await pool.end();
        }

        await insertSuccessMetadata(lambdaName, Date.now() - startTime);
        console.info("✅ PSN Fetcher: Success");
    } catch (err) {
        await insertFailureMetadata(lambdaName, String(err));
        throw err;
    }
}

export const handler = async (event: { profileName?: string; requestId?: string } = {}): Promise<void> => {
    await runFetcher(event.profileName, event.requestId);
};

async function runLocalFetcher() {
    const {values} = parseArgs({options: {"request-id": {type: "string"}}});
    const {config} = await import("dotenv");
    config();

    const requestId = values["request-id"];
    if (!requestId) {
        await runFetcher();
        return;
    }

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        try {
            await runFetcher(undefined, requestId);
            return;
        } catch (error) {
            if (attempt === MAX_ATTEMPTS) throw error;
            console.warn(`Local PSN import attempt ${attempt} failed. Retrying.`);
            await delay(2000);
        }
    }
}

if (!process.env.AWS_LAMBDA_FUNCTION_NAME) {
    runLocalFetcher().catch((e) => {
        console.error(e);
        process.exitCode = 1;
    });
}
