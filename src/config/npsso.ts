import {AuthFailure} from "../psn/auth-metrics";
import {GetParameterCommand, SSMClient} from "@aws-sdk/client-ssm";
import {getMandatoryParam} from "./get-mandatory-param";

const parameterName = "/trophyquest/psn/npsso";
const client = new SSMClient({});

export async function getNpsso(): Promise<{value: string, ageDays?: number}> {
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
        }));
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
    return elapsed >= 0 ? {value, ageDays: Math.floor(elapsed / 86_400_000)} : {value};
}
