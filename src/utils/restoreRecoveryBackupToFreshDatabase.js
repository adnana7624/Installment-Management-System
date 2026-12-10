
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import path from "node:path";
import mongoose from "mongoose";

import {
    mongorestorePath,
    storageDirectory
} from "../config/appPaths.js";

import downloadBackupFromGoogleDrive
    from "./downloadBackupFromGoogleDrive.js";

import extractBackupArchive
    from "./extractBackupArchive.js";

import getRecoveryBackupsFromGoogleDrive
    from "./getRecoveryBackupsFromGoogleDrive.js";

import {
    acquireBackupOperationLock
} from "./backupOperationLock.js";

const execFileAsync = promisify(execFile);

const DATABASE_NAME = "Installment_Management_System";
const REQUIRED_PORT = "27018";

const REQUIRED_COLLECTIONS = [
    "admins",
    "businessinfos",
    "counters",
    "customers",
    "expenses",
    "installments",
    "payments"
];

// ============================================
// Validate Desktop MongoDB Connection
// ============================================

const validateDesktopConnection = () => {
    if (mongoose.connection.readyState !== 1) {
        throw new Error("MongoDB connection is not ready.");
    }

    if (!process.env.MONGO_URI) {
        throw new Error("MongoDB connection URI is missing.");
    }

    const uri = new URL(process.env.MONGO_URI);

    if (
        uri.protocol !== "mongodb:" ||
        !["127.0.0.1", "localhost"].includes(uri.hostname)
    ) {
        throw new Error(
            "Recovery is permitted only on the local IMS MongoDB service."
        );
    }

    if (uri.port !== REQUIRED_PORT) {
        throw new Error(
            "Recovery is permitted only on the dedicated IMS MongoDB port."
        );
    }

    const databaseName = decodeURIComponent(
        uri.pathname.replace(/^\/+/, "").split("/")[0]
    );

    if (databaseName !== DATABASE_NAME) {
        throw new Error(
            "The configured MongoDB database is not the approved IMS database."
        );
    }

    if (
        mongoose.connection.name !== DATABASE_NAME ||
        mongoose.connection.db.databaseName !== DATABASE_NAME
    ) {
        throw new Error(
            "The active MongoDB connection does not match the approved IMS database."
        );
    }

    return {
        uri,
        database: mongoose.connection.db
    };
};

// ============================================
// Verify Database Is Empty
// ============================================

const validateEmptyDatabase = async (database) => {
    const collections = await database
        .listCollections({}, { nameOnly: true })
        .toArray();

    const collectionNames = collections.map(
        collection => collection.name
    );

    const unexpectedCollections = collectionNames.filter(
        name => !REQUIRED_COLLECTIONS.includes(name)
    );

    if (unexpectedCollections.length > 0) {
        throw new Error(
            `Unexpected collections exist: ${unexpectedCollections.join(", ")}`
        );
    }

    for (const name of collectionNames) {
        const count = await database
            .collection(name)
            .countDocuments({});

        if (count > 0) {
            throw new Error(
                `Recovery stopped because "${name}" already contains ${count} documents.`
            );
        }
    }

    return new Set(collectionNames);
};

// ============================================
// Verify Restored Database
// ============================================

const verifyRestoredDatabase = async (database) => {
    const collections = await database
        .listCollections({}, { nameOnly: true })
        .toArray();

    const collectionNames = collections.map(
        collection => collection.name
    );

    const missingCollections = REQUIRED_COLLECTIONS.filter(
        name => !collectionNames.includes(name)
    );

    const unexpectedCollections = collectionNames.filter(
        name => !REQUIRED_COLLECTIONS.includes(name)
    );

    if (missingCollections.length > 0) {
        throw new Error(
            `Restored database is missing collections: ${missingCollections.join(", ")}`
        );
    }

    if (unexpectedCollections.length > 0) {
        throw new Error(
            `Restored database contains unexpected collections: ${unexpectedCollections.join(", ")}`
        );
    }

    const collectionCounts = {};

    for (const name of REQUIRED_COLLECTIONS) {
        collectionCounts[name] = await database
            .collection(name)
            .countDocuments({});
    }

    if (collectionCounts.admins !== 1) {
        throw new Error(
            `Expected one Admin record; found ${collectionCounts.admins}.`
        );
    }

    if (collectionCounts.businessinfos !== 1) {
        throw new Error(
            `Expected one BusinessInfo record; found ${collectionCounts.businessinfos}.`
        );
    }

    const primaryAdmin = await database
        .collection("admins")
        .findOne({ accountKey: "primary" });

    if (!primaryAdmin) {
        throw new Error(
            "The restored primary Admin record could not be verified."
        );
    }

    const primaryBusinessInfo = await database
        .collection("businessinfos")
        .findOne({ settingKey: "primary" });

    if (!primaryBusinessInfo) {
        throw new Error(
            "The restored primary BusinessInfo record could not be verified."
        );
    }

    const totalDocuments = Object.values(collectionCounts)
        .reduce((total, count) => total + count, 0);

    return {
        success: true,
        databaseName: database.databaseName,
        collectionCount: REQUIRED_COLLECTIONS.length,
        totalDocuments,
        collectionCounts,
        primaryAdminVerified: true,
        primaryBusinessInfoVerified: true
    };
};

// ============================================
// Clean Up Failed Partial Restore
// ============================================

const cleanupPartialRestore = async (
    database,
    originalCollectionNames
) => {
    const currentCollections = await database
        .listCollections({}, { nameOnly: true })
        .toArray();

    for (const collection of currentCollections) {
        const name = collection.name;

        if (!REQUIRED_COLLECTIONS.includes(name)) {
            continue;
        }

        if (originalCollectionNames.has(name)) {
            await database.collection(name).deleteMany({});
        } else {
            await database.collection(name).drop();
        }
    }

    // Confirm that cleanup actually succeeded.
    const remainingCollections = await database
        .listCollections({}, { nameOnly: true })
        .toArray();

    for (const collection of remainingCollections) {
        if (!REQUIRED_COLLECTIONS.includes(collection.name)) {
            continue;
        }

        const count = await database
            .collection(collection.name)
            .countDocuments({});

        if (count > 0) {
            throw new Error(
                `Cleanup verification failed: ${collection.name} still contains ${count} documents.`
            );
        }

        if (!originalCollectionNames.has(collection.name)) {
            throw new Error(
                `Cleanup verification failed: newly created collection ${collection.name} still exists.`
            );
        }
    }
};

// ============================================
// Validate Backup BSON Files
// ============================================

const validateBackupFiles = async (sourceBackupPath) => {
    const directoryStats = await fs.stat(sourceBackupPath);

    if (!directoryStats.isDirectory()) {
        throw new Error(
            "The original database backup directory is missing."
        );
    }

    const files = await fs.readdir(sourceBackupPath);

    for (const collection of REQUIRED_COLLECTIONS) {
        const fileName = `${collection}.bson`;
        const bsonPath = path.join(sourceBackupPath, fileName);

        if (!files.includes(fileName)) {
            throw new Error(
                `The required backup file ${fileName} was not found.`
            );
        }

        const stats = await fs.stat(bsonPath);

        if (!stats.isFile() || stats.size === 0) {
            throw new Error(
                `The backup file ${fileName} is missing or empty.`
            );
        }
    }
};

// ============================================
// Restore Backup into Fresh Desktop Database
// ============================================

const restoreRecoveryBackupToFreshDatabase = async ({
    fileId,
    masterKey
}) => {
    let temporaryDirectory = null;
    let restoreStarted = false;
    let operationLock = null;

    let originalCollectionNames = new Set();

    try {
        // 1. Acquire the shared backup/restore lock.
        // This prevents overlap with manual backups,
        // scheduled backups and live database restores.

        operationLock = acquireBackupOperationLock(
            "Fresh Installation Recovery"
        );

        if (!operationLock.acquired) {
            operationLock = null;

            throw new Error(
                "Recovery cannot start because another backup or restore operation is already running."
            );
        }

        // 2. Validate backup ID.

        if (
            typeof fileId !== "string" ||
            !fileId.trim() ||
            fileId.length > 200
        ) {
            throw new Error(
                "Invalid Google Drive backup file ID."
            );
        }

        // 3. Validate recovery encryption key.

        if (
            !Buffer.isBuffer(masterKey) ||
            masterKey.length !== 32
        ) {
            throw new Error(
                "Invalid recovery encryption key."
            );
        }

        // 4. Validate dedicated desktop MongoDB.

        const { uri, database } =
            validateDesktopConnection();

        // 5. Confirm the database is empty.

        originalCollectionNames =
            await validateEmptyDatabase(database);

        // 6. Confirm the selected backup belongs to
        // the verified Google Drive backup list.

        const availableBackups =
            await getRecoveryBackupsFromGoogleDrive();

        const selectedBackup = availableBackups.find(
            backup => backup.fileId === fileId
        );

        if (!selectedBackup) {
            throw new Error(
                "The selected backup is not present in the verified Google Drive backup list."
            );
        }

        // 7. Download encrypted backup.

        const downloaded =
            await downloadBackupFromGoogleDrive(fileId);

        if (
            !downloaded ||
            !Buffer.isBuffer(downloaded.encryptedBuffer)
        ) {
            throw new Error(
                "Downloaded backup data is invalid."
            );
        }

        if (
            downloaded.fileName !== selectedBackup.fileName ||
            downloaded.encryptedSize !== selectedBackup.fileSize ||
            downloaded.encryptedBuffer.length !== selectedBackup.fileSize
        ) {
            throw new Error(
                "Downloaded backup metadata does not match Google Drive."
            );
        }

        // 8. Create temporary directory inside IMS storage.

        await fs.mkdir(storageDirectory, {
            recursive: true
        });

        temporaryDirectory = await fs.mkdtemp(
            path.join(storageDirectory, "fresh-recovery-")
        );

        // 9. Decrypt and extract backup.

        const extractionResult = await extractBackupArchive(
            downloaded.encryptedBuffer,
            temporaryDirectory,
            masterKey
        );

        if (!extractionResult?.success) {
            throw new Error(
                "Backup decryption or extraction was unsuccessful."
            );
        }

        // 10. Validate original database backup folder.

        const sourceBackupPath = path.join(
            temporaryDirectory,
            DATABASE_NAME
        );

        await validateBackupFiles(sourceBackupPath);

        // 11. Confirm mongorestore is available.

        await fs.access(mongorestorePath);

        // 12. Final database emptiness check immediately
        // before importing the backup.

        const finalCollectionNames =
            await validateEmptyDatabase(database);

        for (const name of finalCollectionNames) {
            if (!originalCollectionNames.has(name)) {
                throw new Error(
                    "The database changed during recovery validation. Recovery was cancelled."
                );
            }
        }

        // 13. Restore into the approved database.
        // No --drop option is used.

        console.log(
            `Starting fresh-install recovery into ${DATABASE_NAME}.`
        );

        restoreStarted = true;

        const restoreUri = new URL(uri.toString());
        restoreUri.pathname = "/";

        const restoreResult = await execFileAsync(
            mongorestorePath,
            [
                `--uri=${restoreUri.toString()}`,
                `--nsInclude=${DATABASE_NAME}.*`,
                `--nsFrom=${DATABASE_NAME}.*`,
                `--nsTo=${DATABASE_NAME}.*`,
                "--stopOnError",
                temporaryDirectory
            ],
            {
                windowsHide: true,
                maxBuffer: 20 * 1024 * 1024
            }
        );

        console.log(
            "MongoDB restore command completed."
        );

        if (restoreResult.stderr) {
            console.log(
                "MongoDB restore reported diagnostic output."
            );
        }

        // 14. Verify all restored records.

        const verification =
            await verifyRestoredDatabase(database);

        console.log(
            "Fresh-install recovery verification passed."
        );

        return {
            success: true,
            fileName: downloaded.fileName,
            restoredDatabase: DATABASE_NAME,
            verification
        };

    } catch (error) {
        // 15. Clean partial imported data if restoration began.

        if (
            restoreStarted &&
            mongoose.connection.readyState === 1
        ) {
            try {
                await cleanupPartialRestore(
                    mongoose.connection.db,
                    originalCollectionNames
                );

                console.log(
                    "Partial recovery cleanup and verification completed."
                );

            } catch (cleanupError) {
                console.error(
                    "CRITICAL: Partial recovery cleanup failed:",
                    cleanupError.message
                );

                throw new Error(
                    "CRITICAL: Fresh-install recovery failed and partial database cleanup could not be verified. Do not use the application. " +
                    `Restore error: ${error.message}. ` +
                    `Cleanup error: ${cleanupError.message}`
                );
            }
        }

        throw new Error(
            `Fresh-install recovery failed: ${error.message}`
        );

    } finally {
        // 16. Remove temporary extracted backup files.

        if (temporaryDirectory) {
            await fs.rm(temporaryDirectory, {
                recursive: true,
                force: true
            }).catch(error => {
                console.error(
                    "Temporary recovery directory cleanup failed:",
                    error.message
                );
            });
        }

        // 17. Always release the shared operation lock.

        operationLock?.release();
    }
};

export default restoreRecoveryBackupToFreshDatabase;
