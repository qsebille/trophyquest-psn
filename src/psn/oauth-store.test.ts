import assert from "node:assert/strict";
import test from "node:test";
import {DynamoDBClient, GetItemCommand, UpdateItemCommand} from "@aws-sdk/client-dynamodb";
import {SSMClient} from "@aws-sdk/client-ssm";
import {oauthStore} from "./oauth-store";
import {oauthEnabled} from "../config/npsso";
import {isTokenRejection} from "./player-access-error";

const session = {accessToken: "private-access", refreshToken: "private-refresh", generation: "1:123",
    accessUntil: Date.now() + 3600000, refreshUntil: Date.now() + 86400000};

test("should_read_consistently_and_fence_expired_owners", async t => {
    const commands: UpdateItemCommand[] = [];
    let conflict = false;
    t.mock.method(DynamoDBClient.prototype, "send", async (command: UpdateItemCommand | GetItemCommand) => {
        if (command instanceof GetItemCommand) {
            assert.equal(command.input.ConsistentRead, true);
            return {Item: {revision: {N: "4"}, payload: {S: JSON.stringify(session)}}};
        }
        commands.push(command);
        if (conflict) throw Object.assign(new Error("private"), {name: "ConditionalCheckFailedException"});
        return {};
    });
    assert.deepEqual(await oauthStore.read(), {revision: 4, session});
    assert.ok(await oauthStore.acquire("owner", 4));
    await oauthStore.commit("owner", 4, session);
    assert.match(commands[0].input.ConditionExpression!, /lockExpiresAt <= :now/);
    assert.match(commands[1].input.ConditionExpression!, /lockOwner = :owner AND revision = :rev AND lockExpiresAt > :now/);
    assert.match(commands[1].input.UpdateExpression!, /REMOVE lockOwner, lockExpiresAt/);
    assert.equal(commands[1].input.ExpressionAttributeValues![":next"].N, "5");
    conflict = true;
    assert.equal(await oauthStore.acquire("other", 4), false);
    await assert.rejects(oauthStore.commit("expired", 4, session),
        {category: "OAuthStoreFailure", message: "PSN authentication failed"});
    await oauthStore.release("expired", 4);
});

test("should_isolate_local_authentication_and_respect_rollout_modes", async t => {
    const env = process.env;
    t.after(() => {process.env = env;});
    process.env = {...env, NPSSO: "local"};
    delete process.env.AWS_LAMBDA_FUNCTION_NAME;
    let mode = "enabled";
    const ssm = t.mock.method(SSMClient.prototype, "send", async () => ({Parameter: {Value: mode}}));
    const dynamo = t.mock.method(DynamoDBClient.prototype, "send", async () => assert.fail());
    t.mock.method(globalThis, "fetch", async (_url: URL, init: RequestInit) => init.method === "POST"
        ? Response.json({access_token: "temporary"})
        : new Response(null, {status: 302, headers: {location: "com.scee.psxandroid.scecompcall://redirect/?code=test"}}));
    const {authenticate} = await import("./auth");
    assert.deepEqual(await authenticate("psn-refresher"), {accessToken: "temporary"});
    assert.equal(ssm.mock.callCount(), 0);
    assert.equal(dynamo.mock.callCount(), 0);
    process.env.AWS_LAMBDA_FUNCTION_NAME = "test";
    for (mode of ["disabled", "refresher", "enabled"]) {
        assert.equal(await oauthEnabled("psn-fetcher"), mode === "enabled");
        assert.equal(await oauthEnabled("psn-refresher"), mode !== "disabled");
    }
    mode = "invalid";
    await assert.rejects(oauthEnabled("psn-fetcher"), {category: "SsmUnknown"});
    assert.equal(isTokenRejection("Access token has expired."), true);
    assert.equal(isTokenRejection("Profile is private"), false);
    assert.equal(isTokenRejection("Access denied"), false);
});

test("should_emit_only_safe_shared_metrics_and_never_report_a_store_error_as_psn_rejection", async t => {
    const env = process.env;
    t.after(() => {process.env = env;});
    process.env = {...env, AWS_LAMBDA_FUNCTION_NAME: "test"};
    const lines: string[] = [];
    t.mock.method(process.stdout, "write", (line: string) => {lines.push(line); return true;});
    t.mock.method(SSMClient.prototype, "send", async ({input}: {input: {Name: string}}) => ({
        Parameter: input.Name.endsWith("oauth-mode") ? {Value: "enabled"}
            : {Value: "private-cookie", Version: 1, LastModifiedDate: new Date(123)},
    }));
    let fail = false;
    t.mock.method(DynamoDBClient.prototype, "send", async () => {
        if (fail) throw new Error("private");
        return {Item: {revision: {N: "1"}, payload: {S: JSON.stringify(session)}}};
    });
    const {authenticate} = await import("./auth");
    assert.deepEqual(await authenticate("psn-fetcher"), {accessToken: session.accessToken});
    assert.equal(JSON.parse(lines[0]).Service, "psn-oauth");
    assert.equal(JSON.parse(lines[0]).Outcome, "CacheHit");
    fail = true;
    await assert.rejects(authenticate("psn-refresher"), {category: "OAuthStoreFailure"});
    assert.equal(JSON.parse(lines[2]).OAuthStoreFailure, 1);
    assert.equal(JSON.parse(lines[3]).PsnFailure, undefined);
    assert.doesNotMatch(lines.join(""), /private/);
});
