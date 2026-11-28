export class PlayerAccessError extends Error {
    constructor(readonly status: "PROFILE_UNAVAILABLE" | "PRIVATE_TROPHIES", message: string) {
        super(message);
    }
}

export function isAccessDenied(message: string): boolean {
    return /forbidden|privacy|private|access denied|not granted|not allowed|not authorized/i.test(message);
}
