import {isTokenRejection} from "./player-access-error";
import {AuthorizationPayload, exchangeAccessCodeForAuthTokens} from "psn-api";
import {getNpsso, oauthEnabled} from "../config/npsso";
import {AuthFailure, recordAuthentication} from "./auth-metrics";
import {getAccessCode} from "./oauth-client";
import {getSession, invalidateAccess} from "./oauth-session";
import {oauthStore} from "./oauth-store";
import {emitMetrics} from "../utils/metrics";

const revisions = new WeakMap<AuthorizationPayload, number>();

// Also used by the rotation script. Its stdout must contain only the new secret.
export async function getAuthorizationPayload(npsso: string): Promise<AuthorizationPayload> {
    try {
        const tokens = await exchangeAccessCodeForAuthTokens(await getAccessCode(npsso));
        if (tokens.accessToken?.trim()) return {accessToken: tokens.accessToken};
    } catch (error) {
        if (error instanceof AuthFailure) throw error;
        if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError"
            || (error instanceof TypeError && error.message === "fetch failed"))) {
            throw new AuthFailure("PsnUnavailable");
        }
    }
    throw new AuthFailure("PsnUnknown");
}

export async function authenticate(service: "psn-fetcher" | "psn-refresher"): Promise<AuthorizationPayload> {
    let payload;
    let ageDays: number | undefined;
    try {
        const credential = await getNpsso();
        ageDays = credential.ageDays;
        if (await oauthEnabled(service)) {
            const result = await getSession(credential, oauthStore);
            const {session, outcome} = result;
            payload = {accessToken: session.accessToken};
            revisions.set(payload, result.revision);
            emitMetrics("psn-oauth", outcome, {
                OAuthStoreFailure: 0,
                OAuthLockTimeout: 0,
                OAuthNpssoFallback: Number(outcome === "Fallback"),
                RefreshTokenRemainingSeconds: Math.floor((session.refreshUntil - Date.now()) / 1000),
            }, {RefreshTokenRemainingSeconds: "Seconds"});
        } else {
            payload = await getAuthorizationPayload(credential.value);
        }
    } catch (error) {
        if (error instanceof AuthFailure) recordAuthentication(service, error.category, ageDays);
        throw error;
    }
    recordAuthentication(service, undefined, ageDays);
    return payload;
}

export async function handleTokenRejection(auth: AuthorizationPayload, error: unknown) {
    const revision = revisions.get(auth);
    if (revision === undefined || !(error instanceof Error) || !isTokenRejection(error.message)) return;
    revisions.delete(auth);
    try {
        await invalidateAccess(revision, oauthStore);
    } catch {
        emitMetrics("psn-oauth", "OAuthStoreFailure", {OAuthStoreFailure: 1}, {});
    }
}
