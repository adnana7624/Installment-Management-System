
import Admin from "../models/adminModel.js";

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

import restoreRecoveryBackupToEmptyDatabase
    from "../utils/restoreRecoveryBackupToEmptyDatabase.js";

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
// Connect Google Drive for recovery
// ============================================

export const connectRecoveryGoogleDrive = async (req, res) => {
    try {
        const adminExists = await Admin.exists({});

        if (adminExists) {
            return res.status(403).json({
                success: false,
                message:
                    "Recovery is unavailable because an admin account already exists."
            });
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

        return res.status(500).json({
            success: false,
            message:
                "Unable to start Google recovery authorization."
        });
    }
};

// ============================================
// Verify Recovery Code
// ============================================

export const verifyRecoveryCode = async (req, res) => {
    let masterKey;

    try {
        const adminExists = await Admin.exists({});

        if (adminExists) {
            return res.status(403).json({
                success: false,
                message:
                    "Recovery is unavailable because an admin account already exists."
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

        // Download the encrypted recovery package.
        const result =
            await downloadRecoveryPackageFromGoogleDrive();

        // Recover the original master encryption key.
        masterKey = await unwrapMasterKey(
            result.recoveryPackage,
            recoveryCode
        );

        if (
            !Buffer.isBuffer(masterKey) ||
            masterKey.length !== 32
        ) {
            throw new Error("Recovered encryption key is invalid.");
        }

        // Create temporary server-side recovery session.
        const session = createRecoverySession(masterKey);

        // Clear temporary master key buffer.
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

        const ip = req.ip || "unknown";
        const attemptRecord = getAttemptRecord(ip);

        attemptRecord.attempts += 1;

        console.error(
            "Recovery verification failed:",
            error.message
        );

        return res.status(401).json({
            success: false,
            message:
                "Recovery verification failed. Check your recovery code and Google Drive connection."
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

        return res.status(500).json({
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
// Restore Backup into Fresh Installation
// ============================================

export const restoreRecoveryBackup = async (req, res) => {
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

        // Recovery must only run when no admin exists.
        const adminExists = await Admin.exists({});

        if (adminExists) {
            return res.status(403).json({
                success: false,
                message:
                    "Recovery is unavailable because an admin account already exists."
            });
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

        // Restore the original business backup.
        // This utility must only permit IMS_Clean_Install_Test.
        const result =
            await restoreRecoveryBackupToEmptyDatabase({
                fileId,
                masterKey
            });

        // Invalidate recovery session only after successful verification.
        deleteRecoverySession(recoveryToken);

        return res.status(200).json({
            success: true,
            message:
                "Business backup restored and verified successfully. You can now log in using your original admin credentials.",
            data: result
        });

    } catch (error) {
        console.error(
            "Fresh-install recovery error:",
            error.message
        );

        return res.status(500).json({
            success: false,
            message:
                "Business backup recovery failed. Check the server logs for details."
        });
    }
};
