import {AuthorizationPayload, exchangeAccessCodeForAuthTokens, exchangeNpssoForAccessCode} from "psn-api";

export async function getAuthorizationPayload(npsso: string): Promise<AuthorizationPayload> {
    try {
        const accessCode = await exchangeNpssoForAccessCode(npsso);
        const tokens = await exchangeAccessCodeForAuthTokens(accessCode);
        if (tokens.accessToken?.trim()) return {accessToken: tokens.accessToken};
    } catch {
        // Authentication errors can contain credentials. Never forward them to Lambda logs.
    }
    throw new Error("PSN authentication failed");
}
