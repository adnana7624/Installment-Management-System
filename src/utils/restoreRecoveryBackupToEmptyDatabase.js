
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import mongoose from "mongoose";

import {
    mongorestorePath
} from "../config/appPaths.js";

import Admin from "../models/adminModel.js";

import downloadBackupFromGoogleDrive
    from "./downloadBackupFromGoogleDrive.js";

import extractBackupArchive
    from "./extractBackupArchive.js";

import getRecoveryBackupsFromGoogleDrive
    from "./getRecoveryBackupsFromGoogleDrive.js";

const execFileAsync = promisify(execFile);

const SOURCE_DATABASE = "Installment_Management_System";

const TARGET_DATABASE = "IMS_Clean_Install_Test";

const REQUIRED_COLLECTIONS = [
    "admins",
    "businessinfos",
    "counters",
    "customers",
    "expenses",
    "installments",
    "payments"
];


let restoreInProgress = false;

// ============================================
// Verify Restored Database
// ============================================

const verifyRestoredDatabase = async (database) => {
    const collectionList = await database
        .listCollections({}, { nameOnly: true })
        .toArray();

    const availableCollections = collectionList.map(
        collection => collection.name
    );

    const missingCollections = REQUIRED_COLLECTIONS.filter(
        name => !availableCollections.includes(name)
    );

    const unexpectedCollections = availableCollections.filter(
        name => !REQUIRED_COLLECTIONS.includes(name)
    );

    if (missingCollections.length > 0) {
        throw new Error(
            `Missing collections: ${missingCollections.join(", ")}`
        );
    }

    if (unexpectedCollections.length > 0) {
        throw new Error(
            `Unexpected collections found: ${unexpectedCollections.join(", ")}`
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
            `Expected exactly one restored admin; found ${collectionCounts.admins}.`
        );
    }

    if (collectionCounts.businessinfos !== 1) {
        throw new Error(
            `Expected exactly one business information record; found ${collectionCounts.businessinfos}.`
        );
    }

    const totalDocuments = Object.values(collectionCounts)
        .reduce((total, count) => total + count, 0);

    return {
        success: true,
        databaseName: database.databaseName,
        collectionCount: REQUIRED_COLLECTIONS.length,
        totalDocuments,
        collectionCounts
    };
};

// ============================================
// Validate Empty Recovery Database
// ============================================

const validateEmptyDatabase = async (database) => {
    if (database.databaseName !== TARGET_DATABASE) {
        throw new Error(
            "Recovery rejected: incorrect target database."
        );
    }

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

        if (count !== 0) {
            throw new Error(
                `Recovery rejected: collection "${name}" contains ${count} documents.`
            );
        }
    }

    const adminExists = await Admin.exists({});

    if (adminExists) {
        throw new Error(
            "Recovery rejected: an admin account already exists."
        );
    }

    return collectionNames;
};

// ============================================
// Clean Up Partial Recovery
// ============================================

const cleanupPartialRecovery = async (
    database,
    originalCollectionNames
) => {
    const currentCollections = await database
        .listCollections({}, { nameOnly: true })
        .toArray();

    const currentCollectionNames = currentCollections.map(
        collection => collection.name
    );

    for (const name of currentCollectionNames) {
        if (!REQUIRED_COLLECTIONS.includes(name)) {
            continue;
        }

        if (originalCollectionNames.has(name)) {
            // This collection existed before restoration.
            // It was verified empty, so remove only imported documents.
            await database.collection(name).deleteMany({});
        } else {
            // This collection was created by the failed restoration.
            await database.collection(name).drop();
        }
    }

    console.log(
        "Partial recovery data cleaned up. Original empty collections preserved."
    );
};

// ============================================
// Restore Backup into Empty Database
// ============================================

const restoreRecoveryBackupToEmptyDatabase = async ({
    fileId,
    masterKey
}) => {
    let temporaryDirectory;
    let restoreStarted = false;
    let lockAcquired = false;

    let originalCollectionNames = new Set();

    try {
        // 1. Prevent simultaneous recovery operations.

        if (restoreInProgress) {
            throw new Error(
                "Another recovery operation is already running."
            );
        }

        restoreInProgress = true;
        lockAcquired = true;

        // 2. Validate backup file ID.

        if (
            typeof fileId !== "string" ||
            fileId.trim().length === 0 ||
            fileId.length > 200
        ) {
            throw new Error(
                "Invalid Google Drive backup file ID."
            );
        }

        // 3. Validate recovered master key.

        if (
            !Buffer.isBuffer(masterKey) ||
            masterKey.length !== 32
        ) {
            throw new Error(
                "Invalid recovery session encryption key."
            );
        }

        // 4. Validate MongoDB connection.

        if (!process.env.MONGO_URI) {
            throw new Error(
                "MongoDB URI is missing."
            );
        }

        if (mongoose.connection.readyState !== 1) {
            throw new Error(
                "MongoDB is not connected."
            );
        }

        const targetUri = new URL(
            process.env.MONGO_URI
        );

        if (
            targetUri.protocol !== "mongodb:" &&
            targetUri.protocol !== "mongodb+srv:"
        ) {
            throw new Error(
                "Invalid MongoDB connection URI."
            );
        }

        // Only allow the intended local MongoDB server.
        const allowedHosts = [
            "127.0.0.1",
            "localhost"
        ];

        if (!allowedHosts.includes(targetUri.hostname)) {
            throw new Error(
                "Recovery rejected: MongoDB must use the approved local server."
            );
        }

        if (
            targetUri.port &&
            targetUri.port !== "27017"
        ) {
            throw new Error(
                "Recovery rejected: unexpected MongoDB port."
            );
        }

        // 5. Restrict restoration to the clean test database.

        const targetDatabase = targetUri.pathname
            .replace(/^\/+/, "")
            .split("/")[0];

        if (targetDatabase !== TARGET_DATABASE) {
            throw new Error(
                `Recovery rejected: only ${TARGET_DATABASE} is permitted.`
            );
        }

        const database = mongoose.connection.db;

        if (database.databaseName !== TARGET_DATABASE) {
            throw new Error(
                "Connected MongoDB database does not match the recovery target."
            );
        }

        // 6. Verify that the target database is empty.

        const existingCollectionNames =
            await validateEmptyDatabase(database);

        originalCollectionNames = new Set(
            existingCollectionNames
        );

        // 7. Verify selected Google Drive backup.

        const availableBackups =
            await getRecoveryBackupsFromGoogleDrive();

        const selectedBackup = availableBackups.find(
            backup => backup.fileId === fileId
        );

        if (!selectedBackup) {
            throw new Error(
                "Selected backup was not found in the verified Google Drive backup list."
            );
        }

        // 8. Download encrypted backup.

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
                "Downloaded backup metadata does not match the selected Google Drive backup."
            );
        }

        // 9. Create temporary extraction directory.

        temporaryDirectory = await fs.mkdtemp(
            path.join(
                os.tmpdir(),
                "IMS_Fresh_Recovery_"
            )
        );

        // 10. Decrypt and extract backup.

        const extractionResult = await extractBackupArchive(
            downloaded.encryptedBuffer,
            temporaryDirectory,
            masterKey
        );

        if (!extractionResult?.success) {
            throw new Error(
                "Backup decryption or extraction failed."
            );
        }

        // 11. Verify original database backup directory.

        const sourceBackupPath = path.join(
            temporaryDirectory,
            SOURCE_DATABASE
        );

        const sourceStats = await fs.stat(
            sourceBackupPath
        );

        if (!sourceStats.isDirectory()) {
            throw new Error(
                "Original database backup folder is missing."
            );
        }

        // 12. Validate all seven BSON files.

        for (const collection of REQUIRED_COLLECTIONS) {
            const bsonPath = path.join(
                sourceBackupPath,
                `${collection}.bson`
            );

            const stats = await fs.stat(bsonPath);

            if (
                !stats.isFile() ||
                stats.size === 0
            ) {
                throw new Error(
                    `Invalid or empty backup file: ${collection}.bson`
                );
            }
        }

        // 13. Verify mongorestore executable.

        await fs.access(mongorestorePath);

        // 14. Remove database name from restore URI.
        // Namespace mapping determines the destination database.

        const mongorestoreUri = new URL(
            targetUri.toString()
        );

        mongorestoreUri.pathname = "/";

        // 15. Perform final empty-database check immediately
        // before restoration.

        const finalCollectionNames =
            await validateEmptyDatabase(database);

        for (const name of finalCollectionNames) {
            if (!originalCollectionNames.has(name)) {
                throw new Error(
                    "Recovery cancelled: database collections changed during validation."
                );
            }
        }

        console.log(
            `Starting fresh-install recovery into ${TARGET_DATABASE}...`
        );

        // Mark restoration as started before executing mongorestore.
        restoreStarted = true;

        // 16. Restore original business database into clean target.

        const restoreResult = await execFileAsync(
            mongorestorePath,
            [
                `--uri=${mongorestoreUri.toString()}`,
                `--nsInclude=${SOURCE_DATABASE}.*`,
                `--nsFrom=${SOURCE_DATABASE}.*`,
                `--nsTo=${TARGET_DATABASE}.*`,
                "--stopOnError",
                temporaryDirectory
            ],
            {
                windowsHide: true,
                maxBuffer: 20 * 1024 * 1024
            }
        );

        console.log(
            "Fresh-install restore command completed."
        );

        console.log(
            restoreResult.stdout || ""
        );

        console.log(
            restoreResult.stderr || ""
        );

        // 17. Verify all restored records.

        const verification =
            await verifyRestoredDatabase(database);

        console.log(
            "Fresh-install recovery verification passed."
        );

        return {
            success: true,
            fileName: downloaded.fileName,
            sourceDatabase: SOURCE_DATABASE,
            restoredDatabase: TARGET_DATABASE,
            verification
        };

    } catch (error) {
        // 18. Clean up partial recovery without dropping
        // the entire target database.

        if (
            restoreStarted &&
            mongoose.connection.readyState === 1
        ) {
            try {
                await cleanupPartialRecovery(
                    mongoose.connection.db,
                    originalCollectionNames
                );

            } catch (cleanupError) {
                console.error(
                    "Partial recovery cleanup failed:",
                    cleanupError.message
                );
            }
        }

        throw new Error(
            `Fresh-install recovery failed: ${error.message}`
        );

    } finally {
        // 19. Remove temporary extracted backup files.

        if (temporaryDirectory) {
            await fs.rm(
                temporaryDirectory,
                {
                    recursive: true,
                    force: true
                }
            ).catch(error => {
                console.error(
                    "Temporary recovery cleanup failed:",
                    error.message
                );
            });
        }

        // 20. Release recovery lock.

        if (lockAcquired) {
            restoreInProgress = false;
        }
    }
};

export default restoreRecoveryBackupToEmptyDatabase;

