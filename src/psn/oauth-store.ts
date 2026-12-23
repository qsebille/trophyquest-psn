import {DynamoDBClient, GetItemCommand, UpdateItemCommand} from "@aws-sdk/client-dynamodb";
import {AuthFailure} from "./auth-metrics";
import type {Session, Store} from "./oauth-session";

const item = {TableName: "trophyquest-prod-psn-oauth", Key: {sessionId: {S: "default"}}};
const client = new DynamoDBClient({maxAttempts: 1});
const numeric = (value: number) => ({N: String(value)});

async function update(owner: string, revision: number, action: "acquire" | "release" | "commit", session?: Session) {
    const now = Date.now();
    const acquire = action === "acquire";
    const commit = action === "commit";
    try {
        await client.send(new UpdateItemCommand({
            ...item,
            ConditionExpression: acquire
                ? "(attribute_not_exists(lockOwner) OR lockExpiresAt <= :now) AND " +
                    (revision === 0 ? "(attribute_not_exists(revision) OR revision = :rev)" : "revision = :rev")
                : "lockOwner = :owner AND revision = :rev" + (commit ? " AND lockExpiresAt > :now" : ""),
            UpdateExpression: acquire
                ? "SET lockOwner = :owner, lockExpiresAt = :until, revision = :rev"
                : (commit ? "SET payload = :payload, revision = :next, updatedAt = :now " : "") +
                    "REMOVE lockOwner, lockExpiresAt",
            ExpressionAttributeValues: {
                ":owner": {S: owner}, ":rev": numeric(revision),
                ...(action !== "release" && {":now": numeric(now)}),
                ...(acquire && {":until": numeric(now + 75_000)}),
                ...(commit && {":payload": {S: JSON.stringify(session)}, ":next": numeric(revision + 1)}),
            },
        }), {abortSignal: AbortSignal.timeout(4000)});
        return true;
    } catch (error) {
        if (error instanceof Error && error.name === "ConditionalCheckFailedException" && !commit) return false;
        throw new AuthFailure("OAuthStoreFailure");
    }
}

export const oauthStore: Store = {
    async read() {
        try {
            const {Item} = await client.send(new GetItemCommand({...item, ConsistentRead: true}),
                {abortSignal: AbortSignal.timeout(4000)});
            const revision = Number(Item?.revision?.N ?? 0);
            const session: Session | undefined = Item?.payload?.S ? JSON.parse(Item.payload.S) : undefined;
            if (!Number.isSafeInteger(revision) || revision < 0 || (!!revision !== !!session) ||
                (session && (!Number.isSafeInteger(session.accessUntil) || !Number.isSafeInteger(session.refreshUntil)
                    || !session.accessToken.trim() || !session.refreshToken.trim() || !session.generation.trim()))) {
                throw new AuthFailure("OAuthStoreFailure");
            }
            return {revision, session};
        } catch {
            throw new AuthFailure("OAuthStoreFailure");
        }
    },
    acquire: (owner, revision) => update(owner, revision, "acquire"),
    async commit(owner, revision, session) { await update(owner, revision, "commit", session); },
    async release(owner, revision) { await update(owner, revision, "release"); },
};
