import assert from "node:assert/strict";
import test from "node:test";
import {SSMClient} from "@aws-sdk/client-ssm";

test("should_emit_safe_stage_metrics_and_keep_rotation_silent", async t => {
    const original = process.env;
    t.after(() => { process.env = original; });
    process.env = {...original, AWS_LAMBDA_FUNCTION_NAME: "test"};
    const lines: string[] = [];
    t.mock.method(process.stdout, "write", (line: string) => { lines.push(line); return true; });
    const now = Date.UTC(2026, 11, 22);
    t.mock.method(Date, "now", () => now);
    let modified: Date | undefined = new Date(now - 45.5 * 86_400_000);
    let ssmError: Error | undefined;
    t.mock.method(SSMClient.prototype, "send", async (command: {input: {Name: string}}) => {
        if (command.input.Name.endsWith("oauth-mode")) return {Parameter: {Value: "disabled"}};
        if (ssmError) throw ssmError;
        return {Parameter: {Value: "private-cookie", LastModifiedDate: modified}};
    });
    let status = 302;
    let query = "code=private-code";
    let tokenOk = true;
    t.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => {
        if (init.method === "POST") return Response.json(tokenOk ? {access_token: "private-token"} : {error: "private"});
        if (status === 0) throw new Error("private");
        return new Response(null, {status, headers: {location: "com.scee.psxandroid.scecompcall://redirect/?" + query}});
    });
    const {authenticate, getAuthorizationPayload} = await import("./auth");
    await getAuthorizationPayload("private-cookie");
    assert.equal(lines.length, 0);
    await authenticate("psn-fetcher");
    const success = JSON.parse(lines[0]);
    assert.equal(success.NpssoAgeDays, 45);
    assert.deepEqual(success._aws.CloudWatchMetrics[0].Metrics.find((m: {Name: string}) => m.Name === "NpssoAgeDays"),
        {Name: "NpssoAgeDays", Unit: "None"});
    for (modified of [undefined, new Date(NaN), new Date(now + 1)]) {
        await authenticate("psn-refresher");
        assert.doesNotMatch(lines.at(-1)!, /NpssoAgeDays/);
    }
    modified = new Date(now);
    assert.equal(success.Service, "psn-fetcher");
    assert.equal(success.SsmFailure, 0);
    assert.equal(success.PsnFailure, 0);
    assert.equal(success.PsnRejected, 0);
    assert.equal(success._aws.CloudWatchMetrics[0].Namespace, "TrophyQuest/PSN");
    for (const [http, params, category] of [
        [401, "", "PsnRejected"], [302, "error=access_denied", "PsnRejected"],
        [503, "error=access_denied", "PsnUnavailable"], [429, "", "PsnUnavailable"],
        [403, "", "PsnUnknown"], [302, "error=private", "PsnUnknown"],
        [0, "", "PsnUnknown"], [302, "code=private-code", "PsnUnknown"],
    ] as const) {
        status = http;
        query = params;
        tokenOk = false;
        await assert.rejects(authenticate("psn-refresher"), {category, message: "PSN authentication failed"});
        const event = JSON.parse(lines.at(-1)!);
        assert.equal(event.Service, "psn-refresher");
        assert.equal(event.NpssoAgeDays, 0);
        assert.equal(event.PsnFailure, 1);
        assert.equal(event[category], 1);
        assert.equal(event.PsnRejected, Number(category === "PsnRejected"));
    }
    for (const [name, category] of [["AccessDeniedException", "SsmDenied"], ["ThrottlingException", "SsmUnavailable"],
        ["ParameterNotFound", "SsmMissing"], ["Other", "SsmUnknown"]]) {
        ssmError = Object.assign(new Error("private"), {name});
        await assert.rejects(authenticate("psn-fetcher"), {category});
        const event = JSON.parse(lines.at(-1)!);
        assert.equal(event.Outcome, category);
        assert.doesNotMatch(lines.at(-1)!, /NpssoAgeDays/);
        assert.equal(event.SsmFailure, 1);
        assert.equal(event.PsnFailure, undefined);
    }
    assert.equal(lines.length, 16);
    assert.doesNotMatch(lines.join(""), /private/);
});
