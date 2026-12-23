export function emitMetrics(
    service: "psn-fetcher" | "psn-refresher" | "psn-oauth",
    outcome: string,
    metrics: Record<string, number>,
    units: Record<string, "None" | "Seconds">,
) {
    if (!process.env.AWS_LAMBDA_FUNCTION_NAME) return;

    const event = {
        _aws: {
            Timestamp: Date.now(),
            CloudWatchMetrics: [{
                Namespace: "TrophyQuest/PSN",
                Dimensions: [["Service"]],
                Metrics: Object.keys(metrics).map(Name => ({Name, Unit: units[Name] ?? "Count"})),
            }],
        },
        Service: service,
        Outcome: outcome,
        ...metrics,
    };
    process.stdout.write(JSON.stringify(event) + "\n");
}
