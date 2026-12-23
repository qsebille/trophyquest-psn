import assert from "node:assert/strict";
import test, {afterEach, beforeEach} from "node:test";
import {GetParameterCommand, ParameterNotFound, SSMClient} from "@aws-sdk/client-ssm";
import {Pool} from "pg";
import {getNpsso} from "./npsso";

const originalEnv = process.env;
beforeEach(() => {
    process.env = {...originalEnv, AWS_LAMBDA_FUNCTION_NAME: "test", NPSSO: "local"};
});
afterEach(() => {
    process.env = originalEnv;
});

test("should_read_only_the_local_variable_outside_lambda", async t => {
    delete process.env.AWS_LAMBDA_FUNCTION_NAME;
    const send = t.mock.method(SSMClient.prototype, "send", async () => ({}));
    assert.deepEqual(await getNpsso(), {value: "local"});
    process.env.NPSSO = " ";
    await assert.rejects(getNpsso(), /empty/);
    delete process.env.NPSSO;
    await assert.rejects(getNpsso(), /must be provided/);
    assert.equal(send.mock.callCount(), 0);
});

test("should_reject_missing_or_empty_parameters_without_local_fallback", async t => {
    let response = {};
    t.mock.method(SSMClient.prototype, "send", async () => response);
    await assert.rejects(getNpsso(), /Missing SSM parameter/);
    for (const Value of [undefined, "", "   "]) {
        response = {Parameter: {Value}};
        await assert.rejects(getNpsso(), /Empty SSM parameter/);
    }
});

test("should_report_ssm_errors_without_leaking_details_or_using_local_fallback", async t => {
    let error: Error = new ParameterNotFound({$metadata: {}, message: "private"});
    t.mock.method(SSMClient.prototype, "send", async () => { throw error; });
    await assert.rejects(getNpsso(), {message: "Missing SSM parameter /trophyquest/psn/npsso"});
    error = new Error("private");
    await assert.rejects(getNpsso(), {message: "Could not read SSM parameter /trophyquest/psn/npsso"});
});

test("should_decrypt_once_per_invocation_and_use_rotated_credentials", async t => {
    Object.assign(process.env, {
        PG_HOST: "test", PG_PORT: "5432", PG_DATABASE: "test", PG_USER: "test", PG_PASSWORD: "test", PLAYER_LIMIT: "2",
    });
    t.mock.method(Pool.prototype, "connect", async () => ({query: async () => ({}), release() {}}));
    t.mock.method(Pool.prototype, "query", async () => ({rows: [{id: "1"}, {id: "2"}]}));

    const requests: GetParameterCommand[] = [];
    t.mock.method(SSMClient.prototype, "send", async (command: GetParameterCommand) => {
        if (command.input.Name?.endsWith("oauth-mode")) return {Parameter: {Value: "disabled"}};
        requests.push(command);
        return {Parameter: {Value: "value-" + requests.length}};
    });

    // psn-api captures fetch at import time. Fail before any player changes.
    let authenticated = false;
    const cookies: string[] = [];
    t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
        const cookie = new Headers(init.headers).get("cookie");
        if (cookie) {
            cookies.push(cookie);
            return new Response(null, {status: 302, headers: {location: "com.scee.psxandroid.scecompcall://redirect/?code=test"}});
        }
        if (authenticated && init.method === "POST") return Response.json({access_token: "test"});
        throw new Error("sensitive PSN response");
    });
    const fetcher = await import("../fetcher");
    const refresher = await import("../refresher");
    for (const handler of [fetcher.handler, refresher.handler]) {
        for (let invocation = 0; invocation < 2; invocation++) {
            await assert.rejects(handler({profileName: "test"}), {message: "PSN authentication failed"});
        }
    }
    authenticated = true;
    await assert.rejects(fetcher.handler({profileName: "test"}), {message: "PSN player import failed"});
    await assert.rejects(refresher.handler(), {message: "2 PSN player refreshes failed"});
    assert.equal(requests.length, 6);
    for (const command of requests) {
        assert.ok(command instanceof GetParameterCommand);
        assert.deepEqual(command.input, {Name: "/trophyquest/psn/npsso", WithDecryption: true});
    }
    assert.deepEqual(cookies, [1, 2, 3, 4, 5, 6].map(i => "npsso=value-" + i));
});
