import {emitMetrics} from "../utils/metrics";

type Failure = "SsmMissing" | "SsmEmpty" | "SsmDenied" | "SsmUnavailable" | "SsmUnknown"
    | "OAuthStoreFailure" | "OAuthLockTimeout"
    | "PsnRejected" | "PsnUnavailable" | "PsnUnknown";

export class AuthFailure extends Error {
    constructor(readonly category: Failure, message = "PSN authentication failed") {
        super(message);
    }
}

export function recordAuthentication(service: "psn-fetcher" | "psn-refresher", failure?: Failure, ageDays?: number) {
    const ssmFailed = failure?.startsWith("Ssm") ?? false;
    const oauthFailed = failure === "OAuthStoreFailure" || failure === "OAuthLockTimeout";
    if (oauthFailed) emitMetrics("psn-oauth", failure, {[failure]: 1}, {});
    const metrics = {
        ...(ageDays !== undefined && {NpssoAgeDays: ageDays}),
        SsmFailure: Number(ssmFailed),
        ...(!oauthFailed && !ssmFailed && {
            PsnFailure: Number(!!failure),
            PsnRejected: Number(failure === "PsnRejected"),
            PsnUnavailable: Number(failure === "PsnUnavailable"),
            PsnUnknown: Number(failure === "PsnUnknown"),
        }),
    };
    emitMetrics(service, failure ?? "Success", metrics, {NpssoAgeDays: "None"});
}
