import assert from "node:assert/strict";
import test, {afterEach, beforeEach, mock} from "node:test";
import type {Pool} from "pg";

const original = process.env;
const pool = {} as Pool;
const player = {id: "private-id", pseudo: "private-name", version: "1", reconciliationDue: true, ageSeconds: 30};
const authorize = async () => ({accessToken: "private-token"});
let lines: string[];
beforeEach(() => {
    process.env = {...original, AWS_LAMBDA_FUNCTION_NAME: "test"};
    lines = [];
    mock.method(process.stdout, "write", (line: string) => {lines.push(line); return true;});
    mock.method(console, "info", () => {});
    mock.method(console, "error", () => {});
});
afterEach(() => {mock.restoreAll(); process.env = original;});

function event() {
    assert.equal(lines.length, 1);
    assert.doesNotMatch(lines[0], /private|PsnFailure|SsmFailure/);
    const result = JSON.parse(lines[0]);
    const [contract] = result._aws.CloudWatchMetrics;
    assert.equal(contract.Namespace, "TrophyQuest/PSN");
    assert.deepEqual(contract.Dimensions, [["Service"]]);
    assert.equal(result.Service, "psn-refresher");
    for (const {Name, Unit} of contract.Metrics) {
        assert.equal(Unit, Name === "OldestEligiblePlayerAgeSeconds" ? "Seconds" : "Count");
        assert.ok(Number.isFinite(result[Name]));
    }
    return result;
}

test("should_skip_authentication_and_age_for_an_empty_batch", async () => {
    const {refreshBatch} = await import("./refresher");
    await refreshBatch(pool, [], 1, {authorize: async () => assert.fail()});
    const result = event();
    assert.equal(result.Outcome, "EmptyBatch");
    assert.equal(result.EmptyBatch, 1);
    assert.equal(result.PlayersSelected, 0);
    assert.equal(result.PlayersRefreshed, 0);
    assert.ok(!("OldestEligiblePlayerAgeSeconds" in result));
});

test("should_keep_queue_age_without_counting_auth_failure_as_player_failure", async () => {
    const {refreshBatch} = await import("./refresher");
    await assert.rejects(refreshBatch(pool, [player], 1, {
        authorize: async () => {throw new Error("private-error");},
    }), /private-error/);
    const result = event();
    assert.equal(result.Outcome, "AuthenticationFailed");
    assert.equal(result.PlayersSelected, 1);
    assert.equal(result.PlayersFailed, 0);
    assert.equal(result.PlayersRefreshed, 0);
    assert.equal(result.OldestEligiblePlayerAgeSeconds, 30);
});

test("should_count_commits_skips_and_failures_within_the_reconciliation_budget", async () => {
    const {refreshBatch} = await import("./refresher");
    const players = [30, 900, 0, 60, 120].map((ageSeconds, i) => ({...player, ageSeconds, id: String(i)}));
    const modes: string[] = [];
    const failed: boolean[] = [];
    await assert.rejects(refreshBatch(pool, players, 3, {
        authorize,
        sync: async (_pool, _auth, _pseudo, mode, candidate) => {
            modes.push(mode);
            if (candidate?.id === "1") return null;
            if (candidate?.id === "2" || candidate?.id === "3") throw new Error("private-error");
            return 0;
        },
        recordFailure: async (_pool, _player, reconcile) => {failed.push(reconcile);},
    }), /2 PSN player refreshes failed/);
    assert.deepEqual(modes, ["reconcile", "reconcile", "reconcile", "incremental", "incremental"]);
    assert.deepEqual(failed, [true, false]);
    const result = event();
    assert.equal(result.Outcome, "PlayerFailures");
    assert.equal(result.EmptyBatch, 0);
    assert.equal(result.PlayersSelected, 5);
    assert.equal(result.PlayersRefreshed, 2);
    assert.equal(result.PlayersSkipped, 1);
    assert.equal(result.PlayersFailed, 2);
    assert.equal(result.ReconciliationsSucceeded, 1);
    assert.equal(result.ReconciliationsSkipped, 1);
    assert.equal(result.ReconciliationsFailed, 1);
    assert.equal(result.OldestEligiblePlayerAgeSeconds, 900);
});

test("should_distinguish_skips_from_success_and_stay_silent_locally", async () => {
    const {refreshBatch} = await import("./refresher");
    await refreshBatch(pool, [{...player, ageSeconds: null}, {...player, ageSeconds: -2}], 0,
        {authorize, sync: async () => null});
    assert.equal(event().Outcome, "AllSkipped");
    assert.equal(event().PlayersRefreshed, 0);
    assert.ok(!("OldestEligiblePlayerAgeSeconds" in event()));
    lines = [];
    await refreshBatch(pool, [player], 0, {authorize, sync: async () => 0});
    assert.equal(event().Outcome, "Refreshed");
    assert.equal(event().PlayersRefreshed, 1);
    delete process.env.AWS_LAMBDA_FUNCTION_NAME;
    await refreshBatch(pool, [], 0);
    assert.equal(lines.length, 1);
});
