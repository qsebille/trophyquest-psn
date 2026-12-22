import {AuthorizationPayload, exchangeAccessCodeForAuthTokens} from "psn-api";
import {getNpsso} from "../config/npsso";
import {AuthFailure, recordAuthentication} from "./auth-metrics";

// psn-api 2.18.0 collapses all missing redirects (including HTTP 5xx) into one error.
const redirectUri = "com.scee.psxandroid.scecompcall://redirect";
const authorizeUrl = new URL("https://ca.account.sony.com/api/authz/v3/oauth/authorize");
authorizeUrl.search = new URLSearchParams({
    access_type: "offline",
    client_id: "09515159-7237-4370-9b40-3806e67c0891",
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "psn:mobile.v2.core psn:clientapp",
}).toString();

async function getAccessCode(npsso: string): Promise<string> {
    const response = await fetch(authorizeUrl, {
        headers: {Cookie: "npsso=" + npsso},
        redirect: "manual",
        signal: AbortSignal.timeout(15000),
    });
    await response.body?.cancel().catch(() => {});
    const {status} = response;
    if (status === 429 || status === 408 || status >= 500) throw new AuthFailure("PsnUnavailable");
    if (status === 401) throw new AuthFailure("PsnRejected");
    const location = response.headers.get("location");
    if (!location || status < 300 || status >= 400) throw new AuthFailure("PsnUnknown");
    const redirect = new URL(location);
    if (redirect.protocol + "//" + redirect.host !== redirectUri) throw new AuthFailure("PsnUnknown");
    const error = redirect.searchParams.get("error");
    if (error === "access_denied" || error === "login_required") throw new AuthFailure("PsnRejected");
    if (error === "temporarily_unavailable" || error === "server_error") throw new AuthFailure("PsnUnavailable");
    const code = redirect.searchParams.get("code");
    if (error || !code?.trim()) throw new AuthFailure("PsnUnknown");
    return code;
}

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
        payload = await getAuthorizationPayload(credential.value);
    } catch (error) {
        if (error instanceof AuthFailure) recordAuthentication(service, error.category, ageDays);
        throw error;
    }
    recordAuthentication(service, undefined, ageDays);
    return payload;
}
