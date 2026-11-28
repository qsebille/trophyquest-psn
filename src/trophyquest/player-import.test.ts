import assert from "node:assert/strict";
import test from "node:test";
import type {Pool} from "pg";
import {PlayerAccessError} from "../psn/player-access-error";
import {processPlayerImport} from "./player-import";

function pendingImport() {
    let status = "PENDING";
    let playerId: string | undefined;
    let attempts = 0;
    const pool = {
        connect: async () => ({
            async query(sql: string, parameters: string[]) {
                assert.equal(parameters[0], "request");
                if (sql.includes("pg_try_advisory_lock")) return {rows: [{acquired: true}]};
                if (sql.includes("RETURNING online_id, attempts")) {
                    return {rows: status === "PENDING" ? [{online_id: "PsnPlayer", attempts: ++attempts}] : []};
                }
                if (sql.includes("player_id = $2")) {
                    status = "SUCCEEDED";
                    playerId = parameters[1];
                } else if (sql.includes("status = $2")) {
                    status = parameters[1];
                } else {
                    assert.match(sql, /status = 'FAILED'/);
                    status = "FAILED";
                }
            },
            release(destroy: boolean) {
                assert.equal(destroy, true);
            },
        }),
    } as unknown as Pool;
    return {pool, status: () => status, playerId: () => playerId};
}

test("stores the imported profile and ignores a replay of the completed request", async () => {
    const request = pendingImport();

    await processPlayerImport(request.pool, "request", async onlineId => {
        assert.equal(onlineId, "PsnPlayer");
        return "player-id";
    });
    assert.equal(request.status(), "SUCCEEDED");
    assert.equal(request.playerId(), "player-id");
    await processPlayerImport(request.pool, "request", async () => assert.fail("Import was already completed"));
});

test("ends the request when PSN denies access to the profile or trophies", async () => {
    for (const status of ["PROFILE_UNAVAILABLE", "PRIVATE_TROPHIES"] as const) {
        const request = pendingImport();
        await processPlayerImport(request.pool, "request", async () => {
            throw new PlayerAccessError(status, "Access denied");
        });
        assert.equal(request.status(), status);
    }
});

test("allows Lambda to retry temporary failures and closes the request after the third attempt", async () => {
    const request = pendingImport();
    const importPlayer = async () => {
        throw new Error("PSN is unavailable");
    };
    for (const status of ["PENDING", "PENDING", "FAILED"]) {
        await assert.rejects(processPlayerImport(request.pool, "request", importPlayer), /PSN is unavailable/);
        assert.equal(request.status(), status);
    }
});
