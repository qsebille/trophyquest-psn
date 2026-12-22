type Failure = "SsmMissing" | "SsmEmpty" | "SsmDenied" | "SsmUnavailable" | "SsmUnknown"
    | "PsnRejected" | "PsnUnavailable" | "PsnUnknown";

export class AuthFailure extends Error {
    constructor(readonly category: Failure, message = "PSN authentication failed") {
        super(message);
    }
}

export function recordAuthentication(service: "psn-fetcher" | "psn-refresher", failure?: Failure) {
    if (!process.env.AWS_LAMBDA_FUNCTION_NAME) return;

    const ssmFailed = failure?.startsWith("Ssm") ?? false;
    const metrics = {
        SsmFailure: Number(ssmFailed),
        ...(!ssmFailed && {
            PsnFailure: Number(!!failure),
            PsnRejected: Number(failure === "PsnRejected"),
            PsnUnavailable: Number(failure === "PsnUnavailable"),
            PsnUnknown: Number(failure === "PsnUnknown"),
        }),
    };
    const event = {
        _aws: {
            Timestamp: Date.now(),
            CloudWatchMetrics: [{
                Namespace: "TrophyQuest/PSN",
                Dimensions: [["Service"]],
                Metrics: Object.keys(metrics).map(Name => ({Name, Unit: "Count"})),
            }],
        },
        Service: service,
        Outcome: failure ?? "Success",
        ...metrics,
    };
    process.stdout.write(JSON.stringify(event) + "\n");
}
