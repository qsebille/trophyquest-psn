import {GetParameterCommand, SSMClient} from "@aws-sdk/client-ssm";
import {getMandatoryParam} from "./get-mandatory-param";

const parameterName = "/trophyquest/psn/npsso";
const client = new SSMClient({});

export async function getNpsso(): Promise<string> {
    if (!process.env.AWS_LAMBDA_FUNCTION_NAME) {
        const value = getMandatoryParam("NPSSO").trim();
        if (!value) throw new Error("Local NPSSO is empty");
        return value;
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
            throw new Error(`Missing SSM parameter ${parameterName}`);
        }
        throw new Error(`Could not read SSM parameter ${parameterName}`);
    }

    if (!parameter) throw new Error(`Missing SSM parameter ${parameterName}`);
    const value = parameter.Value?.trim();
    if (!value) throw new Error(`Empty SSM parameter ${parameterName}`);
    return value;
}
