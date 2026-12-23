import assert from "node:assert/strict";
import test from "node:test";
import {getSession, Session, Store} from "./oauth-session";
import {exchange} from "./oauth-client";
import {AuthFailure} from "./auth-metrics";

const credential = {value: "cookie", generation: "1:123"};
const read = async () => credential;
function tokens(refreshToken = "rotated"): Session {
    return {generation: credential.generation, accessToken: "access", refreshToken,
        accessUntil: Date.now() + 3600000, refreshUntil: Date.now() + 86400000};
}

function memory(initial?: Session) {
    let owner: string | undefined;
    let revision = 0;
    let session = initial;
    return {
        async read() { return {revision, session}; },
        async acquire(id, expected) {
            if (owner || revision !== expected) return false;
            owner = id;
            return true;
        },
        async commit(id, expected, next) {
            assert.equal(id, owner);
            assert.equal(expected, revision);
            session = next;
            revision++;
            owner = undefined;
        },
        async release(id) { if (owner === id) owner = undefined; },
    } satisfies Store;
}

test("should_initialize_once_and_reuse_a_cached_access_token", async () => {
    const store = memory();
    const first = await getSession(credential, store, read, async grant => {
        assert.deepEqual(grant, {cookie: credential.value});
        return tokens();
    });
    assert.equal(first.outcome, "Initialized");
    const result = await getSession(credential, store, read, async () => assert.fail());
    assert.equal(result.outcome, "CacheHit");
    assert.deepEqual(result.session, first.session);
});

test("should_rotate_once_for_concurrent_workers_and_accept_an_unchanged_token", async () => {
    for (const refresh of ["old", "new"]) {
        const store = memory({...tokens("old"), accessUntil: Date.now() + 300000});
        let requests = 0;
        const run = () => getSession(credential, store, read, async grant => {
            requests++;
            assert.deepEqual(grant, {refresh: "old"});
            return tokens(refresh);
        });
        const results = await Promise.all([run(), run()]);
        assert.equal(requests, 1);
        assert.equal((await store.read()).revision, 1);
        assert.ok(results.every(r => r.session.refreshToken === refresh));
    }
});

test("should_use_npsso_only_after_expiry_or_confirmed_rejection", async () => {
    for (const expired of [true, false]) {
        const store = memory({...tokens(), accessUntil: 0, ...(expired && {refreshUntil: 0})});
        const calls: string[] = [];
        const result = await getSession(credential, store, read, async grant => {
            calls.push(Object.keys(grant)[0]);
            return "cookie" in grant ? tokens() : null;
        });
        assert.deepEqual(calls, expired ? ["cookie"] : ["refresh", "cookie"]);
        assert.equal(result.outcome, "Fallback");
    }
});

test("should_keep_session_on_transient_failure_and_release_the_lock", async () => {
    const old = {...tokens(), accessUntil: 0};
    const store = memory(old);
    await assert.rejects(getSession(credential, store, read, async grant => {
        assert.ok("refresh" in grant);
        throw new AuthFailure("PsnUnavailable");
    }), {category: "PsnUnavailable"});
    assert.equal((await store.read()).session, old);
    assert.ok(await store.acquire("next", 0));
});

test("should_discard_a_refresh_when_manual_rotation_races_with_publication", async () => {
    const store = memory({...tokens(), accessUntil: 0});
    let current = credential;
    const result = await getSession(credential, store, async () => current, async grant => {
        if ("refresh" in grant) {
            current = {generation: "2:234", value: "replacement"};
            return tokens("obsolete");
        }
        assert.equal(grant.cookie, "replacement");
        return tokens("new");
    });
    assert.equal(result.session.generation, current.generation);
    assert.equal(result.session.refreshToken, "new");
    assert.equal((await store.read()).revision, 1);
});

test("should_classify_token_errors_without_leaking_credentials", async t => {
    let response: Response;
    t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
        assert.equal(url.pathname, "/api/authz/v3/oauth/token");
        assert.equal((init.body as URLSearchParams).get("grant_type"), "refresh_token");
        return response;
    });
    const call = () => exchange({refresh: "secret"});
    response = Response.json({error: "invalid_grant"}, {status: 400});
    assert.equal(await call(), null);
    for (const status of [200, 400, 401, 429, 503]) {
        response = Response.json({error: "secret"}, {status});
        await assert.rejects(call(), {category: status >= 429 ? "PsnUnavailable" : "PsnUnknown",
            message: "PSN authentication failed"});
    }
    const raw = {access_token: "access", refresh_token: "next", expires_in: 3600, refresh_token_expires_in: 86400};
    response = Response.json({...raw, expires_in: -1});
    await assert.rejects(call(), {category: "PsnUnknown"});
    response = Response.json(raw);
    assert.equal((await call())?.refreshToken, "next");
});

test("should_ignore_stale_access_token_rejections", async () => {
    const {invalidateAccess} = await import("./oauth-session");
    const store = memory(tokens());
    await invalidateAccess(0, store);
    assert.equal((await store.read()).session?.accessUntil, 0);
    const fresh = await getSession(credential, store, read, async () => tokens());
    await invalidateAccess(0, store);
    assert.equal((await store.read()).session, fresh.session);
});

test("should_stop_waiting_for_a_busy_lease_without_contacting_sony", async t => {
    let now = 0;
    t.mock.method(Date, "now", () => now);
    const store = memory();
    store.acquire = async () => {
        now += 81_000;
        return false;
    };
    await assert.rejects(getSession(credential, store, read, async () => assert.fail()),
        {category: "OAuthLockTimeout"});
});

test("should_not_use_an_unpublished_session_after_a_lost_write", async () => {
    const store = memory();
    store.commit = async () => { throw new AuthFailure("OAuthStoreFailure"); };
    await assert.rejects(getSession(credential, store, read, async () => tokens()),
        {category: "OAuthStoreFailure"});
    assert.equal((await store.read()).session, undefined);
    assert.ok(await store.acquire("next", 0));
});
