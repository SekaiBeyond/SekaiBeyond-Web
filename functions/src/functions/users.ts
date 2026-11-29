import { HttpsError, onCall } from "firebase-functions/v2/https";
import { onDocumentDeleted } from "firebase-functions/v2/firestore";
import { getStorage } from "firebase-admin/storage";
import { getAuth } from "firebase-admin/auth";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import {
    ADMIN_GROUPS,
    adminTransaction,
    isStaffOrAbove,
    isValidGroup,
    MANAGEABLE_GROUPS,
    normalizeGroup,
    requireAuth,
    requireCanManage,
    requireRegisteredSession,
    requireStaff,
} from "../utils/auth";
import { emailIndexRef } from "../utils/accountEmail";
import {
    accountDeletionAfterMoveMail,
    accountDeletionMail,
    limitNoticedChange,
    readMailLanguage,
    sendNotice,
} from "../utils/accountMail";
import { liveEmailUndos } from "../utils/emailUndo";
import { RESEND_API_KEY } from "../utils/resendClient";
import { BAN_CLEARED, BAN_NOTES_CLEARED, enableSignIn, hasBan, setAuthDisabled } from "../utils/bans";
import { deletionExpiresAt } from "../utils/config";
import { credentialsRef, googleBindingOf, googleIndexRef } from "../utils/credentials";
import { deletionPending } from "../utils/deletion";
import { appRecordName, appsCol, deleteFromApps, readApp, signOutOfApps } from "../utils/apps";
import { accountLinksQuery, type AppLinkDoc, appLinkUserName } from "../utils/appLinks";
import { extendedExpiry, isMembershipActive, MAX_GRANT_DAYS, startedAtAfter } from "../utils/membership";
import { db } from "../utils/firebase";
import { isoOrNull } from "../utils/helpers";
import { pastEventIds, shelfPassports, toStringIds } from "../utils/publicProfile";
import { decodeUpload, detectImageMime, isStorageUrl, MAX_UPLOAD_SIZE_MB, saveUpload } from "../utils/storage";
import { sanitizeDisplayText, validateBoolean, validateDocId, validateInstant } from "../utils/validation";
import { parseVisibilityInput, readVisibility } from "../utils/visibility";
import { performer, recordDoc, recordRef } from "../utils/records";
import { endSessions, sessionsRef } from "../utils/sessions";

export const getPublicProfile = onCall({maxInstances: 20}, async (request) => {
    const callerUid = await requireAuth(request);

    const targetUid = validateDocId((request.data as {uid?: string})?.uid, "uid");
    const userSnap = await db.collection("users").doc(targetUid).get();
    if (!userSnap.exists) {
        throw new HttpsError("not-found", "User not found.");
    }

    const data = userSnap.data()!;
    const visibility = readVisibility(data.profileVisibility);
    const isSelf = callerUid === targetUid;
    const showBadges = isSelf || visibility.badges;
    const showEvents = isSelf || visibility.events;
    const showPassports = isSelf || visibility.passports;

    const badgeEarnedAt: Record<string, string> = {};
    if (showBadges) {
        const rawEarnedAt = (data.badgeEarnedAt ?? {}) as Record<string, Timestamp>;
        for (const [k, v] of Object.entries(rawEarnedAt)) {
            const iso = isoOrNull(v);
            if (iso) badgeEarnedAt[k] = iso;
        }
    }

    const rawStaffEvents = showEvents ? toStringIds(data.eventStaffEvents) : [];
    const [pastEvents, passports] = await Promise.all([
        pastEventIds(rawStaffEvents),
        showPassports ? shelfPassports(targetUid) : [],
    ]);
    const eventStaffEvents = rawStaffEvents.filter(id => pastEvents.has(id));

    return {
        displayName: data.displayName ?? "",
        photoURL: data.photoURL ?? "",
        bannerURL: data.bannerURL ?? "",
        joinedAt: isoOrNull(data.joinedAt) ?? new Date().toISOString(),
        attendedEvents: showEvents ? (data.attendedEvents ?? []) : [],
        eventStaffEvents,
        badges: showBadges ? (data.badges ?? []) : [],
        badgeEarnedAt,
        passports,
        passportPageHidden: showPassports && data.hidePassportPage === true,
        group: normalizeGroup(data.group),
        isMember: isMembershipActive(data),
        title: data.title ?? "",
        titleCn: data.titleCn ?? "",
        visibility: {badges: showBadges, events: showEvents, passports: showPassports},
    };
});

export const getGoogleProfile = onCall({maxInstances: 10}, async (request) => {
    const uid = await requireAuth(request);
    await requireStaff(uid);

    const targetUid = validateDocId((request.data as {uid?: string})?.uid, "uid");
    const google = googleBindingOf(await credentialsRef(targetUid).get());
    if (!google) return null;

    const clean = (name: string) => sanitizeDisplayText(name).slice(0, 50);
    return {
        name: clean(google.name),
        signUpName: clean(google.signUpName),
        photoURL: google.photoURL.slice(0, 500),
    };
});

export const setProfileVisibility = onCall({maxInstances: 10}, async (request) => {
    const uid = await requireAuth(request);

    const sections = parseVisibilityInput((request.data as {sections?: unknown})?.sections);

    const userRef = db.collection("users").doc(uid);
    await db.runTransaction(async (txn) => {
        const snap = await txn.get(userRef);
        if (!snap.exists) throw new HttpsError("not-found", "User not found.");
        txn.update(userRef, {profileVisibility: {...readVisibility(snap.data()?.profileVisibility), ...sections}});
    });
});

function requireAdminOver(callerSnap: FirebaseFirestore.DocumentSnapshot, targetData: FirebaseFirestore.DocumentData): void {
    const callerGroup = callerSnap.data()?.group;
    if (!ADMIN_GROUPS.includes(callerGroup)) {
        throw new HttpsError("permission-denied", "Insufficient permissions.");
    }
    requireCanManage(callerGroup, targetData.group);
}

interface ProfileTarget {
    targetUid: string;
    isSelf: boolean;
    targetData: FirebaseFirestore.DocumentData;
    callerName: string;
}

async function resolveProfileTarget(callerUid: string, rawTargetUid: unknown): Promise<ProfileTarget> {
    const targetUid = rawTargetUid === undefined || rawTargetUid === null
        ? callerUid
        : validateDocId(rawTargetUid, "targetUid");
    const isSelf = targetUid === callerUid;

    const callerSnap = await db.collection("users").doc(callerUid).get();
    const targetSnap = isSelf ? callerSnap : await db.collection("users").doc(targetUid).get();
    if (!targetSnap.exists) {
        throw new HttpsError("not-found", "User not found.");
    }

    if (!isSelf) requireAdminOver(callerSnap, targetSnap.data()!);

    return {
        targetUid,
        isSelf,
        targetData: targetSnap.data()!,
        callerName: callerSnap.data()?.displayName ?? "",
    };
}

function canSetOwnImages(userData: FirebaseFirestore.DocumentData): boolean {
    return isMembershipActive(userData) || isStaffOrAbove(userData.group);
}

function decodeProfileImage(input: {data?: string; contentType?: string}): {buffer: Buffer; contentType: string} {
    const {data: dataBase64, contentType} = input;

    if (!dataBase64 || !contentType) {
        throw new HttpsError("invalid-argument", "Missing data or contentType.");
    }

    const buffer = decodeUpload(dataBase64, contentType, {
        types: ["image/webp", "image/jpeg", "image/png"],
        maxMb: MAX_UPLOAD_SIZE_MB,
        kind: "Image",
        detect: detectImageMime,
    });
    return {buffer, contentType};
}

async function saveProfileImage(path: string, buffer: Buffer, contentType: string): Promise<string> {
    return `${await saveUpload(path, buffer, contentType)}&t=${Date.now()}`;
}

async function googlePhotoURL(uid: string): Promise<string> {
    return googleBindingOf(await credentialsRef(uid).get())?.photoURL ?? "";
}

export const updateDisplayName = onCall({maxInstances: 20}, async (request) => {
    const uid = await requireAuth(request);

    const input = request.data as {displayName?: string; targetUid?: string};
    const raw = input?.displayName;
    if (typeof raw !== "string") {
        throw new HttpsError("invalid-argument", "displayName must be a string.");
    }

    const sanitized = sanitizeDisplayText(raw);
    if (sanitized.length === 0) {
        throw new HttpsError("invalid-argument", "displayName is required.");
    }
    if (sanitized.length > 50) {
        throw new HttpsError("invalid-argument", "displayName exceeds maximum length.");
    }

    const {targetUid, isSelf, targetData, callerName} = await resolveProfileTarget(uid, input?.targetUid);
    const oldName = targetData.displayName ?? "";

    await db.collection("users").doc(targetUid).update({displayName: sanitized});

    if (!isSelf && oldName !== sanitized) {
        await recordRef().set(recordDoc("name-set", {
            performedBy: uid,
            performedByName: callerName,
            targetUid,
            targetName: sanitized,
            oldName,
            newName: sanitized,
        }));
    }

    return {displayName: sanitized};
});
export const uploadAvatar = onCall({maxInstances: 10}, async (request) => {
    const uid = await requireAuth(request);

    const input = request.data as {data?: string; contentType?: string; targetUid?: string};
    const {targetUid, isSelf, targetData, callerName} = await resolveProfileTarget(uid, input.targetUid);

    if (isSelf && !canSetOwnImages(targetData)) {
        throw new HttpsError("permission-denied", "An active membership is required to upload an avatar.");
    }

    const {buffer, contentType} = decodeProfileImage(input);
    const downloadUrl = await saveProfileImage(`avatars/${targetUid}`, buffer, contentType);

    await db.collection("users").doc(targetUid).update({photoURL: downloadUrl});

    if (!isSelf) {
        await recordRef().set(recordDoc("avatar-set", {
            performedBy: uid,
            performedByName: callerName,
            targetUid,
            targetName: targetData.displayName ?? "",
        }));
    }

    return {url: downloadUrl};
});
export const deleteAvatar = onCall({maxInstances: 10}, async (request) => {
    const uid = await requireAuth(request);

    const input = request.data as {targetUid?: string};
    const {targetUid, isSelf, targetData, callerName} = await resolveProfileTarget(uid, input?.targetUid);

    if (isSelf && !canSetOwnImages(targetData) && !isStorageUrl(targetData.photoURL)) {
        throw new HttpsError("permission-denied", "An active membership is required to delete an avatar.");
    }

    await getStorage().bucket().file(`avatars/${targetUid}`).delete({ignoreNotFound: true});

    const photoURL = (await googlePhotoURL(targetUid)).slice(0, 500);
    await db.collection("users").doc(targetUid).update({photoURL});

    if (!isSelf) {
        await recordRef().set(recordDoc("avatar-remove", {
            performedBy: uid,
            performedByName: callerName,
            targetUid,
            targetName: targetData.displayName ?? "",
        }));
    }

    return {photoURL};
});
export const uploadBanner = onCall({maxInstances: 10}, async (request) => {
    const uid = await requireAuth(request);

    const userRef = db.collection("users").doc(uid);
    const snap = await userRef.get();
    if (!snap.exists) {
        throw new HttpsError("not-found", "User not found.");
    }
    if (!canSetOwnImages(snap.data()!)) {
        throw new HttpsError("permission-denied", "An active membership is required to upload a banner.");
    }

    const {buffer, contentType} = decodeProfileImage(request.data as {data?: string; contentType?: string});
    const downloadUrl = await saveProfileImage(`banners/${uid}`, buffer, contentType);

    await userRef.update({bannerURL: downloadUrl});

    return {url: downloadUrl};
});
export const deleteBanner = onCall({maxInstances: 10}, async (request) => {
    const uid = await requireAuth(request);

    const input = request.data as {targetUid?: string};
    const {targetUid, isSelf, targetData, callerName} = await resolveProfileTarget(uid, input?.targetUid);

    await getStorage().bucket().file(`banners/${targetUid}`).delete({ignoreNotFound: true});
    await db.collection("users").doc(targetUid).update({bannerURL: FieldValue.delete()});

    if (!isSelf) {
        await recordRef().set(recordDoc("banner-remove", {
            performedBy: uid,
            performedByName: callerName,
            targetUid,
            targetName: targetData.displayName ?? "",
        }));
    }
});

function readTitle(raw: unknown): string {
    if (raw === undefined || raw === null) return "";
    if (typeof raw !== "string") throw new HttpsError("invalid-argument", "Invalid title.");
    const title = sanitizeDisplayText(raw);
    if (title.length > 100) throw new HttpsError("invalid-argument", "Invalid title.");
    return title;
}

// Who last put a staff+ user in their group, and when, for the admin panel's
// user detail. Kept on the user doc, as records only last 30 days, and dropped
// when they go back to user.
const GROUP_ASSIGNER_CLEARED = {
    groupAssignedBy: FieldValue.delete(),
    groupAssignedByName: FieldValue.delete(),
    groupAssignedAt: FieldValue.delete(),
};

export const changeUserGroup = onCall({maxInstances: 10}, async (request) => {
    const uid = await requireAuth(request, "staff");

    const input = request.data as {targetUid?: string; newGroup?: string; title?: unknown; titleCn?: unknown};
    const targetUid = validateDocId(input.targetUid, "targetUid");
    const newGroup = input.newGroup;

    if (!isValidGroup(newGroup)) {
        throw new HttpsError("invalid-argument", "Invalid group.");
    }

    if (uid === targetUid) {
        throw new HttpsError("permission-denied", "Cannot change your own group.");
    }

    const shouldHaveTitle = ["staff", "core-staff"].includes(newGroup);
    const title = readTitle(input.title);
    const titleCn = readTitle(input.titleCn);
    if ((title || titleCn) && !shouldHaveTitle) {
        throw new HttpsError("invalid-argument", "Title can only be set for staff or core-staff.");
    }

    const oldGroup = await adminTransaction(uid, async (txn, callerSnap) => {
        const targetSnap = await txn.get(db.collection("users").doc(targetUid));
        if (!targetSnap.exists) throw new HttpsError("not-found", "Target user not found.");
        const targetData = targetSnap.data()!;

        const callerGroup = callerSnap.data()!.group;
        const oldGroup = normalizeGroup(targetData.group);
        requireCanManage(callerGroup, oldGroup);
        if (callerGroup !== "president" && !MANAGEABLE_GROUPS.includes(newGroup)) {
            throw new HttpsError("permission-denied", "Cannot assign this group.");
        }

        const by = performer(uid, callerSnap);
        txn.update(db.collection("users").doc(targetUid), {
            group: newGroup,
            title: shouldHaveTitle ? title : FieldValue.delete(),
            titleCn: shouldHaveTitle ? titleCn : FieldValue.delete(),
            ...(oldGroup === newGroup ? {} : newGroup === "user" ? GROUP_ASSIGNER_CLEARED : {
                groupAssignedBy: by.performedBy,
                groupAssignedByName: by.performedByName,
                groupAssignedAt: FieldValue.serverTimestamp(),
            }),
        });
        const fields = {
            ...by,
            targetUid,
            targetName: targetData.displayName ?? "",
        };
        txn.set(recordRef(), recordDoc("group-assign", {...fields, oldGroup, newGroup}));

        const oldTitle: string = targetData.title ?? "";
        const oldTitleCn: string = targetData.titleCn ?? "";
        if (oldTitle !== title || oldTitleCn !== titleCn) {
            txn.set(recordRef(), recordDoc("title-set", {
                ...fields,
                oldTitle,
                newTitle: title,
                oldTitleCn,
                newTitleCn: titleCn,
            }));
        }
        return oldGroup;
    });

    if (oldGroup !== newGroup) await signOutOfApps(targetUid);
});
export const setMembership = onCall({maxInstances: 10}, async (request) => {
    const uid = await requireAuth(request, "staff");
    const input = request.data as {targetUid?: string; expiresAt?: string | null; extendDays?: number};
    const targetUid = validateDocId(input.targetUid, "targetUid");

    const hasExpiresAt = "expiresAt" in input;
    const hasExtendDays = input.extendDays !== undefined;
    if (hasExpiresAt === hasExtendDays) {
        throw new HttpsError("invalid-argument", "Provide exactly one of expiresAt or extendDays.");
    }

    let absoluteExpiry: Timestamp | null = null;
    if (hasExpiresAt && input.expiresAt !== null) {
        const iso = validateInstant(input.expiresAt, "expiresAt");
        if (!iso) {
            throw new HttpsError("invalid-argument", "expiresAt must be a date or null.");
        }
        absoluteExpiry = Timestamp.fromDate(new Date(iso));
    }

    let extendDays = 0;
    if (hasExtendDays) {
        extendDays = input.extendDays!;
        if (!Number.isInteger(extendDays) || extendDays === 0 || Math.abs(extendDays) > MAX_GRANT_DAYS) {
            throw new HttpsError("invalid-argument",
                `extendDays must be a non-zero integer within ${MAX_GRANT_DAYS} days.`);
        }
    }

    return adminTransaction(uid, async (txn, callerSnap) => {
        const targetSnap = await txn.get(db.collection("users").doc(targetUid));
        if (!targetSnap.exists) throw new HttpsError("not-found", "Target user not found.");

        const targetData = targetSnap.data()!;
        requireCanManage(callerSnap.data()!.group, targetData.group);

        const oldExpiry: Timestamp | null = targetData.membershipExpiresAt ?? null;
        const newExpiry = hasExtendDays
            ? extendedExpiry(oldExpiry, extendDays)
            : absoluteExpiry;
        const newStart = startedAtAfter(targetData, newExpiry);

        txn.update(db.collection("users").doc(targetUid), {
            membershipExpiresAt: newExpiry === null ? FieldValue.delete() : newExpiry,
            membershipStartedAt: newStart ?? FieldValue.delete(),
        });

        const recordType = newExpiry === null
            ? "membership-revoke"
            : hasExtendDays ? "membership-extend" : "membership-grant";
        txn.set(recordRef(), recordDoc(recordType, {
            ...performer(uid, callerSnap),
            targetUid,
            targetName: targetData.displayName ?? "",
            oldExpiresAt: isoOrNull(oldExpiry) ?? "",
            newExpiresAt: isoOrNull(newExpiry) ?? "",
            extendDays: hasExtendDays ? extendDays : null,
        }));

        return {membershipExpiresAt: isoOrNull(newExpiry)};
    });
});
export const setUserTitle = onCall({maxInstances: 10}, async (request) => {
    const uid = await requireAuth(request, "staff");
    const input = request.data as {targetUid?: string; title?: unknown; titleCn?: unknown};
    const targetUid = validateDocId(input.targetUid, "targetUid");
    const title = readTitle(input.title);
    const titleCn = readTitle(input.titleCn);

    await adminTransaction(uid, async (txn, callerSnap) => {
        const targetSnap = await txn.get(db.collection("users").doc(targetUid));
        if (!targetSnap.exists) throw new HttpsError("not-found", "Target user not found.");

        const callerGroup = callerSnap.data()!.group;
        const targetGroup = targetSnap.data()!.group;

        if (!["staff", "core-staff"].includes(targetGroup)) {
            throw new HttpsError("invalid-argument", "Title can only be set for staff or core-staff.");
        }

        if (targetGroup === "core-staff" && callerGroup !== "president") {
            throw new HttpsError("permission-denied",
                "Only the president can set the title of a core-staff member.");
        }

        txn.update(db.collection("users").doc(targetUid), {
            title: title || FieldValue.delete(),
            titleCn: titleCn || FieldValue.delete(),
        });
        txn.set(recordRef(), recordDoc("title-set", {
            ...performer(uid, callerSnap),
            targetUid,
            targetName: targetSnap.data()!.displayName ?? "",
            oldTitle: targetSnap.data()!.title ?? "",
            newTitle: title,
            oldTitleCn: targetSnap.data()!.titleCn ?? "",
            newTitleCn: titleCn,
        }));
    });
});
export const toggleUserBadge = onCall({maxInstances: 10}, async (request) => {
    const uid = await requireAuth(request, "staff");

    const input = request.data as {targetUid?: string; badgeId?: string; grant?: unknown};
    const targetUid = validateDocId(input.targetUid, "targetUid");
    const badgeId = validateDocId(input.badgeId, "badgeId");
    const grant = validateBoolean(input.grant, "grant");

    await adminTransaction(uid, async (txn, callerSnap) => {
        const targetSnap = await txn.get(db.collection("users").doc(targetUid));
        if (!targetSnap.exists) throw new HttpsError("not-found", "User not found.");
        requireCanManage(callerSnap.data()!.group, targetSnap.data()!.group);

        const badgeSnap = await txn.get(db.collection("badges").doc(badgeId));
        if (!badgeSnap.exists) throw new HttpsError("not-found", "Badge not found.");

        txn.update(db.collection("users").doc(targetUid), {
            badges: grant ? FieldValue.arrayUnion(badgeId) : FieldValue.arrayRemove(badgeId),
            [`badgeEarnedAt.${badgeId}`]: grant ? FieldValue.serverTimestamp() : FieldValue.delete(),
        });
        txn.set(recordRef(), recordDoc(grant ? "achievement-grant" : "achievement-revoke", {
            ...performer(uid, callerSnap),
            targetUid,
            targetName: targetSnap.data()!.displayName ?? "",
            badgeId,
            badgeName: badgeSnap.data()?.name ?? badgeId,
        }));
    });
});

function readBanReason(raw: unknown): string {
    if (raw === undefined || raw === null) return "";
    if (typeof raw !== "string") throw new HttpsError("invalid-argument", "Invalid reason.");
    const reason = sanitizeDisplayText(raw);
    if (reason.length > 500) throw new HttpsError("invalid-argument", "Invalid reason.");
    return reason;
}

export const banUser = onCall({maxInstances: 10}, async (request) => {
    const uid = await requireAuth(request, "staff");
    const input = request.data as {targetUid?: string; until?: string | null; reason?: unknown};
    const targetUid = validateDocId(input.targetUid, "targetUid");
    if (targetUid === uid) {
        throw new HttpsError("permission-denied", "Cannot ban yourself.");
    }

    let until: Timestamp | null = null;
    if (input.until !== undefined && input.until !== null) {
        const iso = validateInstant(input.until, "until");
        if (!iso || Date.parse(iso) <= Date.now()) {
            throw new HttpsError("invalid-argument", "until must be a time to come, or null.");
        }
        until = Timestamp.fromDate(new Date(iso));
    }
    const reason = readBanReason(input.reason);

    const ban = await adminTransaction(uid, async (txn, callerSnap) => {
        const targetRef = db.collection("users").doc(targetUid);
        const targetSnap = await txn.get(targetRef);
        if (!targetSnap.exists) throw new HttpsError("not-found", "Target user not found.");
        const targetData = targetSnap.data()!;
        requireCanManage(callerSnap.data()!.group, targetData.group);

        const callerName: string = callerSnap.data()!.displayName ?? "";
        txn.update(targetRef, {
            bannedAt: FieldValue.serverTimestamp(),
            bannedUntil: until ?? FieldValue.delete(),
            ...BAN_NOTES_CLEARED,
        });
        txn.set(recordRef(), recordDoc("account-ban", {
            performedBy: uid,
            performedByName: callerName,
            targetUid,
            targetName: targetData.displayName ?? "",
            banUntil: isoOrNull(until) ?? "",
            banReason: reason,
        }));
        return {until: isoOrNull(until), reason, byName: callerName};
    });

    try {
        await setAuthDisabled(targetUid, true);
    } finally {
        await endSessions(targetUid, null);
    }

    const targetRef = db.collection("users").doc(targetUid);
    await db.runTransaction(async (txn) => {
        if (!hasBan((await txn.get(targetRef)).data())) return;
        txn.update(targetRef, {banReason: ban.reason, bannedBy: uid, bannedByName: ban.byName});
    });
    return {ban: {...ban, at: new Date().toISOString()}};
});

export const unbanUser = onCall({maxInstances: 10}, async (request) => {
    const uid = await requireAuth(request, "staff");
    const targetUid = validateDocId((request.data as {targetUid?: string})?.targetUid, "targetUid");

    const lifted = await adminTransaction(uid, async (txn, callerSnap) => {
        const targetRef = db.collection("users").doc(targetUid);
        const targetSnap = await txn.get(targetRef);
        if (!targetSnap.exists) throw new HttpsError("not-found", "Target user not found.");
        const targetData = targetSnap.data()!;
        requireCanManage(callerSnap.data()!.group, targetData.group);
        if (!hasBan(targetData)) return false;

        txn.update(targetRef, BAN_CLEARED);
        txn.set(recordRef(), recordDoc("account-unban", {
            ...performer(uid, callerSnap),
            targetUid,
            targetName: targetData.displayName ?? "",
        }));
        return true;
    });

    if (lifted) await enableSignIn(targetUid);
});

export const requestAccountDeletion = onCall({maxInstances: 10, secrets: [RESEND_API_KEY]}, async (request) => {
    const input = (request.data ?? {}) as {targetUid?: string; language?: unknown};
    const ownAccount = !input.targetUid || input.targetUid === request.auth?.uid;
    const callerUid = ownAccount ? await requireRegisteredSession(request) : await requireAuth(request);
    const targetUid = input.targetUid ? validateDocId(input.targetUid, "targetUid") : callerUid;
    if (targetUid === callerUid) await limitNoticedChange(callerUid, "deletion");

    const {deleteAt, notify} = await db.runTransaction(async (txn) => {
        const [callerSnap, targetSnap] = await Promise.all([
            txn.get(db.collection("users").doc(callerUid)),
            txn.get(db.collection("users").doc(targetUid)),
        ]);

        if (!targetSnap.exists) {
            throw new HttpsError("not-found", "User not found.");
        }
        const targetData = targetSnap.data()!;

        if (callerUid !== targetUid) requireAdminOver(callerSnap, targetData);

        if (deletionPending(targetData)) {
            throw new HttpsError("already-exists", "deletion-already-pending");
        }

        const ownRequest = callerUid === targetUid;
        const undos = ownRequest ? await liveEmailUndos(txn, targetUid, targetData) : [];
        let deleteAt = deletionExpiresAt();
        for (const undo of undos) {
            const expiresAt: Timestamp = undo.get("expiresAt");
            if (expiresAt.toMillis() > deleteAt.toMillis()) deleteAt = expiresAt;
        }

        const callerName = callerSnap.exists
            ? (callerSnap.data()!.displayName ?? "")
            : (targetData.displayName ?? "");

        txn.update(db.collection("users").doc(targetUid), {deleteAt, deletionRequestedBy: callerUid});
        txn.set(recordRef(), recordDoc("account-deletion-requested", {
            performedBy: callerUid,
            performedByName: callerName,
            targetUid,
            targetName: targetData.displayName ?? "",
        }));
        return {
            deleteAt,
            notify: ownRequest ? {
                email: (targetData.email as string | undefined) ?? "",
                movedOff: undos.filter(undo => !undo.get("restoredAt")).map(undo => undo.get("oldEmail") as string),
            } : null,
        };
    });

    if (notify) {
        const language = readMailLanguage(input.language);
        if (notify.email) await sendNotice(await accountDeletionMail(notify.email, deleteAt.toDate(), language));
        for (const oldEmail of new Set(notify.movedOff)) {
            await sendNotice(await accountDeletionAfterMoveMail(oldEmail, deleteAt.toDate(), language));
        }
    }
});
export const cancelAccountDeletion = onCall({maxInstances: 10}, async (request) => {
    const callerUid = await requireAuth(request);
    const inputTarget = (request.data as {targetUid?: string})?.targetUid;
    const targetUid = inputTarget ? validateDocId(inputTarget, "targetUid") : callerUid;

    await db.runTransaction(async (txn) => {
        const [callerSnap, targetSnap] = await Promise.all([
            txn.get(db.collection("users").doc(callerUid)),
            txn.get(db.collection("users").doc(targetUid)),
        ]);

        if (!targetSnap.exists) {
            throw new HttpsError("not-found", "User not found.");
        }
        const targetData = targetSnap.data()!;
        if (!deletionPending(targetData)) {
            throw new HttpsError("not-found", "No pending deletion.");
        }

        if (callerUid !== targetUid) {
            requireAdminOver(callerSnap, targetData);
        } else if (targetData.deletionRequestedBy !== callerUid) {
            throw new HttpsError("permission-denied", "Only staff can cancel this deletion.", {
                code: "deletion-by-staff",
            });
        }

        const callerName = callerSnap.exists
            ? (callerSnap.data()!.displayName ?? "")
            : (targetData.displayName ?? "");

        txn.update(db.collection("users").doc(targetUid), {
            deleteAt: FieldValue.delete(),
            deletionRequestedBy: FieldValue.delete(),
        });
        txn.set(recordRef(), recordDoc("account-deletion-cancelled", {
            performedBy: callerUid,
            performedByName: callerName,
            targetUid,
            targetName: targetData.displayName ?? "",
        }));
    });
});
export const onUserDeleted = onDocumentDeleted(
    {document: "users/{uid}", maxInstances: 10, retry: true},
    async (event) => {
        const data = event.data?.data();
        const uid = event.params.uid;

        try {
            await getAuth().deleteUser(uid);
        } catch (err: unknown) {
            const code = (err as {code?: string})?.code;
            if (code !== "auth/user-not-found") {
                console.error(`onUserDeleted: deleteUser failed for ${uid}`, err);
                throw err;
            }
        }
        await deleteFromApps(uid);

        const credentials = await credentialsRef(uid).get();
        const sub = googleBindingOf(credentials)?.sub;
        const emailRef = data?.email ? emailIndexRef(data.email) : null;
        const holdsEmail = emailRef ? (await emailRef.get()).get("uid") === uid : false;
        const release = db.batch();
        release.delete(credentials.ref);
        if (sub) release.delete(googleIndexRef(sub));
        if (emailRef && holdsEmail) release.delete(emailRef);
        await release.commit();

        for (const path of [`avatars/${uid}`, `banners/${uid}`]) {
            try {
                await getStorage().bucket().file(path).delete({ignoreNotFound: true});
            } catch (err) {
                console.error(`onUserDeleted: ${path} delete failed`, err);
            }
        }

        try {
            await db.recursiveDelete(sessionsRef(uid));
        } catch (err) {
            console.error(`onUserDeleted: sessions delete failed for ${uid}`, err);
        }

        const links = await accountLinksQuery(uid).get();
        if (!links.empty) {
            const apps = await db.getAll(...links.docs.map(doc => appsCol().doc((doc.data() as AppLinkDoc).appId)));
            const unlink = db.batch();
            links.docs.forEach((doc, i) => {
                const link = doc.data() as AppLinkDoc;
                unlink.delete(doc.ref);
                unlink.set(recordRef(`account-deleted-unlink-${link.appId}-${uid}`), recordDoc("account-app-unlink", {
                    targetUid: uid,
                    targetName: data?.displayName ?? "",
                    appId: link.appId,
                    appName: appRecordName(readApp(apps[i]), link.appId),
                    appUserName: appLinkUserName(link.appUserName),
                    linkEndedBy: "account-deleted",
                }));
            });
            await unlink.commit();
        }

        try {
            await recordRef(`account-deleted-${uid}`).set(recordDoc("account-deleted", {
                targetUid: uid,
                targetName: data?.displayName ?? "",
                targetEmail: data?.email ?? "",
            }));
        } catch (err) {
            console.error(`onUserDeleted: record write failed for ${uid}`, err);
        }
    }
);
