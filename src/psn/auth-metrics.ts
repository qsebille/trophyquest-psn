import {emitMetrics} from "../utils/metrics";

type Failure = "SsmMissing" | "SsmEmpty" | "SsmDenied" | "SsmUnavailable" | "SsmUnknown"
    | "PsnRejected" | "PsnUnavailable" | "PsnUnknown";

export class AuthFailure extends Error {
    constructor(readonly category: Failure, message = "PSN authentication failed") {
        super(message);
    }
}

export function recordAuthentication(service: "psn-fetcher" | "psn-refresher", failure?: Failure, ageDays?: number) {
    const ssmFailed = failure?.startsWith("Ssm") ?? false;
    const metrics = {
        ...(ageDays !== undefined && {NpssoAgeDays: ageDays}),
        SsmFailure: Number(ssmFailed),
        ...(!ssmFailed && {
            PsnFailure: Number(!!failure),
            PsnRejected: Number(failure === "PsnRejected"),
            PsnUnavailable: Number(failure === "PsnUnavailable"),
            PsnUnknown: Number(failure === "PsnUnknown"),
        }),
    };
    emitMetrics(service, failure ?? "Success", metrics, {NpssoAgeDays: "None"});
}
