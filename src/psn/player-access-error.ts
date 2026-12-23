export class PlayerAccessError extends Error {
    constructor(readonly status: "PROFILE_UNAVAILABLE" | "PRIVATE_TROPHIES", message: string) {
        super(message);
    }
}

export function isAccessDenied(message: string): boolean {
    return /forbidden|privacy|private|access denied|not granted|not allowed|not authorized/i.test(message);
}

// psn-api often drops status codes. Only trust explicit access-token errors.
export function isTokenRejection(message: string) {
    return /^(invalid_token|(?:the )?access token (?:is |has )?(?:invalid|expired|revoked)|invalid access token)[.!]?$/i.test(message.trim());
}
