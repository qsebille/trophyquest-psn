import {AuthFailure} from "./auth-metrics";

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

export async function getAccessCode(npsso: string): Promise<string> {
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

export type Tokens = {accessToken: string, accessUntil: number, refreshToken: string, refreshUntil: number};

// Match psn-api 2.18.0's public mobile client. The SDK drops HTTP status and OAuth errors.
const clientAuthorization = "Basic MDk1MTUxNTktNzIzNy00MzcwLTliNDAtMzgwNmU2N2MwODkxOnVjUGprYTV0bnRCMktxc1A=";

function expiry(start: number, seconds: unknown, margin: number) {
    if (typeof seconds !== "number" || !Number.isSafeInteger(seconds) || seconds <= margin ||
        !Number.isSafeInteger(start + seconds * 1000)) throw new AuthFailure("PsnUnknown");
    return start + seconds * 1000;
}

export async function exchange(grant: {cookie: string} | {refresh: string}): Promise<Tokens | null> {
    try {
        const body = new URLSearchParams({token_format: "jwt"});
        if ("cookie" in grant) {
            body.set("grant_type", "authorization_code");
            body.set("code", await getAccessCode(grant.cookie));
            body.set("redirect_uri", redirectUri);
        } else {
            body.set("grant_type", "refresh_token");
            body.set("refresh_token", grant.refresh);
            body.set("scope", "psn:mobile.v2.core psn:clientapp");
        }
        const start = Date.now();
        const response = await fetch(new URL("token", authorizeUrl), {
            method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
            headers: {Authorization: clientAuthorization}, body,
        });
        if ([408, 429].includes(response.status) || response.status >= 500) {
            await response.body?.cancel().catch(() => {});
            throw new AuthFailure("PsnUnavailable");
        }
        const raw = await response.json();
        if (!raw || typeof raw !== "object") throw new AuthFailure("PsnUnknown");
        if (!response.ok || raw.error) {
            if ("refresh" in grant && response.status === 400 && raw.error === "invalid_grant") return null;
            throw new AuthFailure("PsnUnknown");
        }
        if (typeof raw.access_token !== "string" || !raw.access_token.trim() ||
            typeof raw.refresh_token !== "string" || !raw.refresh_token.trim() ||
            (raw.token_type !== undefined && String(raw.token_type).toLowerCase() !== "bearer")) {
            throw new AuthFailure("PsnUnknown");
        }
        return {
            accessToken: raw.access_token, refreshToken: raw.refresh_token,
            accessUntil: expiry(start, raw.expires_in, 360),
            refreshUntil: expiry(start, raw.refresh_token_expires_in, 300),
        };
    } catch (error) {
        if (error instanceof AuthFailure) throw error;
        if (error instanceof Error && ["TimeoutError", "AbortError", "TypeError"].includes(error.name)) {
            throw new AuthFailure("PsnUnavailable");
        }
        throw new AuthFailure("PsnUnknown");
    }
}
