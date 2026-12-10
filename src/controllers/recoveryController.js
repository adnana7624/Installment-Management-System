import getApplicationSetupState
    from "../utils/getApplicationSetupState.js";

import getRecoveryBackupsFromGoogleDrive
    from "../utils/getRecoveryBackupsFromGoogleDrive.js";

import {
    generateGoogleAuthUrl
} from "../config/googleDrive.js";

import restoreRecoveryBackupToTestDatabase
    from "../utils/restoreRecoveryBackupToTestDatabase.js";

import {
    unwrapMasterKey
} from "../utils/recoveryKey.js";

import downloadRecoveryPackageFromGoogleDrive
    from "../utils/downloadRecoveryPackageFromGoogleDrive.js";

import {
    createRecoverySession,
    deleteRecoverySession
} from "../utils/recoverySession.js";

import restoreRecoveryBackupToFreshDatabase
    from "../utils/restoreRecoveryBackupToFreshDatabase.js";

const MAX_ATTEMPTS = 5;
const LOCK_DURATION_MS = 15 * 60 * 1000;

const recoveryAttempts = new Map();

const getAttemptRecord = (ip) => {
    const now = Date.now();
    const record = recoveryAttempts.get(ip);

    if (!record || now >= record.resetAt) {
        const newRecord = {
            attempts: 0,
            resetAt: now + LOCK_DURATION_MS
        };

        recoveryAttempts.set(ip, newRecord);

        return newRecord;
    }

    return record;
};

// ============================================
// Check Whether Recovery Is Allowed
// ============================================

const checkRecoveryAvailability = async (res) => {
    const setupState = await getApplicationSetupState();

    if (setupState.state === "ready") {
        res.status(403).json({
            success: false,
            message:
                "Recovery is unavailable because this application is already initialized."
        });

        return false;
    }

    if (setupState.state !== "recovery") {
        res.status(409).json({
            success: false,
            message:
                "Recovery is blocked because the database is not in a valid fresh-install state."
        });

        return false;
    }

    return true;
};

// ============================================
// Connect Google Drive for Recovery
// ============================================

export const connectRecoveryGoogleDrive = async (req, res) => {
    try {
        const allowed = await checkRecoveryAvailability(res);

        if (!allowed) {
            return;
        }

        const authUrl = generateGoogleAuthUrl("recovery");

        return res.status(200).json({
            success: true,
            message: "Google recovery authorization URL generated.",
            data: {
                authUrl
            }
        });

    } catch (error) {
        console.error(
            "Recovery Google authorization error:",
            error.message
        );

        return res.status(503).json({
            success: false,
            message:
                "Unable to start Google recovery authorization. Check the database connection."
        });
    }
};

// ============================================
// Verify Recovery Code
// ============================================

export const verifyRecoveryCode = async (req, res) => {
    let masterKey;

    try {
        const allowed = await checkRecoveryAvailability(res);

        if (!allowed) {
            return;
        }

    } catch (error) {
        console.error(
            "Recovery setup-state check failed:",
            error.message
        );

        return res.status(503).json({
            success: false,
            message:
                "Unable to verify application recovery status."
        });
    }

    const recoveryCode = req.body?.recoveryCode;

    if (
        typeof recoveryCode !== "string" ||
        recoveryCode.length < 20 ||
        recoveryCode.length > 200
    ) {
        return res.status(400).json({
            success: false,
            message: "Please provide a valid recovery code."
        });
    }

    const ip = req.ip || "unknown";
    const attemptRecord = getAttemptRecord(ip);

    if (attemptRecord.attempts >= MAX_ATTEMPTS) {
        return res.status(429).json({
            success: false,
            message:
                "Too many recovery attempts. Please try again after 15 minutes."
        });
    }

    // Download failures are server/Google Drive errors.
    // They must not count as incorrect recovery codes.

    let packageResult;

    try {
        packageResult =
            await downloadRecoveryPackageFromGoogleDrive();

    } catch (error) {
        console.error(
            "Recovery package download failed:",
            error.message
        );

        return res.status(503).json({
            success: false,
            message:
                "Unable to download the recovery package from Google Drive. Check the Google Drive connection and try again."
        });
    }

    // Only recovery-key verification failures count
    // toward the five-attempt limit.

    try {
        masterKey = await unwrapMasterKey(
            packageResult.recoveryPackage,
            recoveryCode
        );

        if (
            !Buffer.isBuffer(masterKey) ||
            masterKey.length !== 32
        ) {
            throw new Error(
                "Recovered encryption key is invalid."
            );
        }

    } catch (error) {
        if (Buffer.isBuffer(masterKey)) {
            masterKey.fill(0);
            masterKey = null;
        }

        attemptRecord.attempts += 1;

        console.warn(
            `Recovery code verification failed. Attempts: ${attemptRecord.attempts}/${MAX_ATTEMPTS}.`
        );

        return res.status(401).json({
            success: false,
            message:
                "The recovery code is incorrect or the recovery package could not be verified."
        });
    }

    try {
        const session = createRecoverySession(masterKey);

        // The session keeps its own copy of the master key.
        masterKey.fill(0);
        masterKey = null;

        recoveryAttempts.delete(ip);

        return res.status(200).json({
            success: true,
            message: "Recovery code verified successfully.",
            data: {
                recoveryToken: session.token,
                expiresAt: session.expiresAt
            }
        });

    } catch (error) {
        if (Buffer.isBuffer(masterKey)) {
            masterKey.fill(0);
        }

        console.error(
            "Recovery session creation failed:",
            error.message
        );

        return res.status(500).json({
            success: false,
            message:
                "Recovery code was verified, but a recovery session could not be created. Please try again."
        });
    }
};

// ============================================
// Get Google Drive Recovery Backups
// ============================================

export const getRecoveryBackups = async (req, res) => {
    try {
        const backups =
            await getRecoveryBackupsFromGoogleDrive();

        return res.status(200).json({
            success: true,
            message:
                "Google Drive backups retrieved successfully.",
            data: {
                count: backups.length,
                backups
            }
        });

    } catch (error) {
        console.error(
            "Recovery backup listing error:",
            error.message
        );

        return res.status(503).json({
            success: false,
            message:
                "Unable to retrieve Google Drive backups."
        });
    }
};

// ============================================
// Restore Backup into Isolated Test Database
// ============================================

export const restoreRecoveryBackupTest = async (req, res) => {
    try {
        const { fileId } = req.params;

        if (
            !fileId ||
            typeof fileId !== "string" ||
            fileId.length > 200
        ) {
            return res.status(400).json({
                success: false,
                message: "A valid backup file ID is required."
            });
        }

        const masterKey = req.recovery?.masterKey;

        if (
            !Buffer.isBuffer(masterKey) ||
            masterKey.length !== 32
        ) {
            return res.status(401).json({
                success: false,
                message: "A valid recovery session is required."
            });
        }

        const result =
            await restoreRecoveryBackupToTestDatabase({
                fileId,
                masterKey
            });

        return res.status(200).json({
            success: true,
            message:
                "Backup restored and verified in the isolated recovery test database.",
            data: result
        });

    } catch (error) {
        console.error(
            "Recovery test restore error:",
            error.message
        );

        return res.status(500).json({
            success: false,
            message: "Recovery test restoration failed.",
            error: error.message
        });
    }
};

// ============================================
// Restore Backup into Fresh Desktop Installation
// ============================================

export const restoreRecoveryBackup = async (req, res) => {
    const { fileId } = req.params;

    if (
        !fileId ||
        typeof fileId !== "string" ||
        !fileId.trim() ||
        fileId.length > 200
    ) {
        return res.status(400).json({
            success: false,
            message: "A valid backup file ID is required."
        });
    }

    try {
        // Recheck application state immediately before restoration.

        const allowed = await checkRecoveryAvailability(res);

        if (!allowed) {
            return;
        }

        const masterKey = req.recovery?.masterKey;
        const recoveryToken = req.recovery?.token;

        if (
            !Buffer.isBuffer(masterKey) ||
            masterKey.length !== 32 ||
            typeof recoveryToken !== "string"
        ) {
            return res.status(401).json({
                success: false,
                message: "A valid recovery session is required."
            });
        }

        // Production restore uses the dedicated desktop utility.
        // The test database utility is not used here.

        const result =
            await restoreRecoveryBackupToFreshDatabase({
                fileId,
                masterKey
            });

        // Invalidate the recovery session only after
        // the restored database passes verification.

        deleteRecoverySession(recoveryToken);

        return res.status(200).json({
            success: true,
            message:
                "Business data restored and verified successfully. You can now log in using your original admin credentials.",
            data: result
        });

    } catch (error) {
        if (
            error.message?.includes(
                "another backup or restore operation is already running"
            )
        ) {
            return res.status(409).json({
                success: false,
                message: error.message
            });
        }
        console.error(
            "Fresh-install recovery error:",
            error.message
        );

        return res.status(500).json({
            success: false,
            message:
                "Business data recovery failed. The database was not confirmed as restored. Check the server logs before retrying."
        });
    }
};