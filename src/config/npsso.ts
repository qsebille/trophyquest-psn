import {AuthFailure} from "../psn/auth-metrics";
import {GetParameterCommand, SSMClient} from "@aws-sdk/client-ssm";
import {getMandatoryParam} from "./get-mandatory-param";

const parameterName = "/trophyquest/psn/npsso";
const client = new SSMClient({});

export type Credential = {value: string, ageDays?: number, generation?: string};

export async function getNpsso(): Promise<Credential> {
    if (!process.env.AWS_LAMBDA_FUNCTION_NAME) {
        const value = getMandatoryParam("NPSSO").trim();
        if (!value) throw new Error("Local NPSSO is empty");
        return {value};
    }

    let parameter;
    try {
        const response = await client.send(new GetParameterCommand({
            Name: parameterName,
            WithDecryption: true,
        }), {abortSignal: AbortSignal.timeout(4000)});
        parameter = response.Parameter;
    } catch (error) {
        if (error instanceof Error && error.name === "ParameterNotFound") {
            throw new AuthFailure("SsmMissing", `Missing SSM parameter ${parameterName}`);
        }
        const name = error instanceof Error ? error.name : "";
        const status = (error as {$metadata?: {httpStatusCode?: number}} | null)?.$metadata?.httpStatusCode;
        const denied = name === "AccessDeniedException" || status === 403;
        const temporary = status === 429 || (status && status >= 500)
            || ["TimeoutError", "ThrottlingException", "TooManyUpdates"].includes(name);
        throw new AuthFailure(denied ? "SsmDenied" : temporary ? "SsmUnavailable" : "SsmUnknown", `Could not read SSM parameter ${parameterName}`);
    }

    if (!parameter) throw new AuthFailure("SsmMissing", `Missing SSM parameter ${parameterName}`);
    const value = parameter.Value?.trim();
    if (!value) throw new AuthFailure("SsmEmpty", `Empty SSM parameter ${parameterName}`);
    const modified = parameter.LastModifiedDate;
    const elapsed = modified instanceof Date ? Date.now() - modified.getTime() : NaN;
    return {
        value,
        ...(elapsed >= 0 && {ageDays: Math.floor(elapsed / 86_400_000)}),
        ...(parameter.Version && modified && Number.isFinite(elapsed) && {generation: parameter.Version + ":" + modified.getTime()}),
    };
}

export async function oauthEnabled(service: string): Promise<boolean> {
    if (!process.env.AWS_LAMBDA_FUNCTION_NAME) return false;
    try {
        const {Parameter} = await client.send(new GetParameterCommand({Name: "/trophyquest/psn/oauth-mode"}),
            {abortSignal: AbortSignal.timeout(4000)});
        switch (Parameter?.Value) {
            case "disabled": return false;
            case "refresher": return service === "psn-refresher";
            case "enabled": return true;
        }
    } catch (error) {
        if (error instanceof Error && error.name === "ParameterNotFound") return false;
    }
    throw new AuthFailure("SsmUnknown", "Cannot read PSN OAuth mode");
}
