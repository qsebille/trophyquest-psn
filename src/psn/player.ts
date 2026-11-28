import {AuthorizationPayload} from "psn-api";
import {isAccessDenied, PlayerAccessError} from "./player-access-error";

export interface PsnPlayer {
    id: string,
    pseudo: string,
    avatarUrl: string,
}


export async function fetchPsnPlayer(
    auth: AuthorizationPayload,
    profileName: string,
): Promise<PsnPlayer> {
    const {getProfileFromUserName} = await import("psn-api");

    const userPsn = await getProfileFromUserName(auth, profileName).catch(error => {
        if (error instanceof Error &&
            (isAccessDenied(error.message) || /not found|does not exist|no such user/i.test(error.message))) {
            throw new PlayerAccessError("PROFILE_UNAVAILABLE", error.message);
        }
        throw error;
    });
    const avatarUrls = userPsn.profile.avatarUrls;
    const avatarUrl = avatarUrls[avatarUrls.length - 1]?.avatarUrl ?? null;
    const profilePictureUrls = userPsn.profile.personalDetail?.profilePictureUrls ?? [];
    const profilePictureUrl = profilePictureUrls[profilePictureUrls.length - 1]?.profilePictureUrl ?? null;
    return {
        id: userPsn.profile.accountId,
        pseudo: userPsn.profile.onlineId,
        avatarUrl: profilePictureUrl ?? avatarUrl ?? null
    } as PsnPlayer;
}