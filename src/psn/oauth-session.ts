import {randomUUID} from "node:crypto";
import {setTimeout as sleep} from "node:timers/promises";
import {Credential, getNpsso} from "../config/npsso";
import {AuthFailure} from "./auth-metrics";
import {exchange, Tokens} from "./oauth-client";

export type Session = Tokens & {generation: string};
export type Snapshot = {revision: number, session?: Session};
export interface Store {
    read(): Promise<Snapshot>;
    acquire(owner: string, revision: number): Promise<boolean>;
    commit(owner: string, revision: number, session: Session): Promise<void>;
    release(owner: string, revision: number): Promise<void>;
}

function usable(session: Session, credential: Credential): boolean {
    return session.generation === credential.generation && session.accessUntil > Date.now() + 360_000;
}

export async function getSession(initial: Credential, store: Store, readCredential = getNpsso, request = exchange) {
    const owner = randomUUID();
    const deadline = Date.now() + 80_000;
    let delay = 250;
    let credential = initial;
    while (Date.now() < deadline) {
        if (!credential.generation) throw new AuthFailure("SsmUnknown");
        const {session, revision} = await store.read();
        if (session && usable(session, credential)) return {session, revision, outcome: "CacheHit"};
        if (!await store.acquire(owner, revision)) {
            await sleep(delay + Math.random() * 250);
            delay = Math.min(delay * 2, 3000);
            credential = await readCredential();
            continue;
        }
        let committed = false;
        try {
            // Acquisition checks the revision. No other owner can publish this snapshot.
            credential = await readCredential();
            const generation = credential.generation;
            if (!generation) throw new AuthFailure("SsmUnknown");
            const previous = session?.generation === generation ? session : undefined;
            let tokens: Tokens | null = null;
            if (previous && previous.refreshUntil > Date.now() + 300_000) {
                tokens = await request({refresh: previous.refreshToken});
            }
            const outcome = tokens ? "Refreshed" : previous ? "Fallback" : "Initialized";
            if (!tokens) tokens = await request({cookie: credential.value});
            if (!tokens) throw new AuthFailure("PsnUnknown");
            credential = await readCredential();
            if (credential.generation !== generation) continue;
            const next = {...tokens, generation};
            await store.commit(owner, revision, next);
            committed = true;
            return {session: next, revision: revision + 1, outcome};
        } finally {
            if (!committed) await store.release(owner, revision);
        }
    }
    throw new AuthFailure("OAuthLockTimeout");
}

// Only invalidate the exact session used by the failed request. Never overwrite a rotation.
export async function invalidateAccess(revision: number, store: Store) {
    const current = await store.read();
    if (current.revision !== revision || !current.session) return;
    const owner = randomUUID();
    if (!await store.acquire(owner, revision)) return;
    try {
        await store.commit(owner, revision, {...current.session, accessUntil: 0});
    } catch (error) {
        await store.release(owner, revision);
        throw error;
    }
}
