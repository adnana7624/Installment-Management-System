import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import path from "node:path";
import mongoose from "mongoose";

import {
    backupDirectory,
    mongodumpPath
} from "../config/appPaths.js";

import cleanupOldBackups from "./cleanupOldBackups.js";
import createBackupArchive from "./createBackupArchive.js";
import uploadBackupToGoogleDrive from "./uploadBackupToGoogleDrive.js";

import {
    acquireBackupOperationLock
} from "./backupOperationLock.js";

const execFileAsync = promisify(execFile);

const EXPECTED_DATABASE_NAME =
    process.env.IMS_DATABASE_NAME?.trim() ||
    "Installment_Management_System";

const REQUIRED_COLLECTIONS = [
    "admins",
    "businessinfos",
    "counters",
    "customers",
    "expenses",
    "installments",
    "payments"
];

const backupDatabase = async ({
    lockAlreadyAcquired = false
} = {}) => {

    let operationLock = null;

    if (!lockAlreadyAcquired) {
        operationLock =
            acquireBackupOperationLock("Database Backup");

        if (!operationLock.acquired) {
            throw new Error(
                `Cannot start backup. ${operationLock.activeOperation} is already running.`
            );
        }
    }

    let archivePath = null;

    try {
        // 1. Validate the MongoDB URI before creating
        // folders or executing mongodump.
        if (!process.env.MONGO_URI) {
            throw new Error(
                "Backup rejected: MONGO_URI is not configured."
            );
        }

        let databaseName;

        try {
            const mongoUrl = new URL(process.env.MONGO_URI);

            databaseName = decodeURIComponent(
                mongoUrl.pathname
                    .replace(/^\/+/, "")
                    .split("/")[0]
            );
        } catch {
            throw new Error(
                "Backup rejected: MONGO_URI is invalid."
            );
        }

        if (databaseName !== EXPECTED_DATABASE_NAME) {
            throw new Error(
                "Backup rejected: unexpected MongoDB database name."
            );
        }
        if (
            mongoose.connection.readyState !== 1 ||
            mongoose.connection.name !== databaseName
        ) {
            throw new Error(
                "Backup rejected: connected MongoDB database does not match MONGO_URI."
            );
        }

        // 2. Use the centralized application paths.
        const backupRoot = backupDirectory;

        const timestamp = new Date()
            .toISOString()
            .replace(/[:.]/g, "-");

        const backupPath = path.join(
            backupRoot,
            timestamp
        );

        await fs.mkdir(backupPath, {
            recursive: true
        });

        // 3. Create MongoDB backup.
        await execFileAsync(
            mongodumpPath,
            [
                `--uri=${process.env.MONGO_URI}`,
                `--out=${backupPath}`
            ],
            { windowsHide: true }
        );

        // 4. Verify the local backup.
        const databaseBackupPath = path.join(
            backupPath,
            databaseName
        );

        const backupFiles = await fs.readdir(
            databaseBackupPath
        );

        const bsonFiles = backupFiles.filter(file =>
            file.endsWith(".bson")
        );

        const missingCollections = REQUIRED_COLLECTIONS.filter(
            collectionName =>
                !backupFiles.includes(`${collectionName}.bson`)
        );

        if (missingCollections.length > 0) {
            throw new Error(
                `Local backup verification failed. Missing collections: ${missingCollections.join(", ")}`
            );
        }

        // Verify every required BSON file is non-empty.
        for (const collectionName of REQUIRED_COLLECTIONS) {
            const bsonPath = path.join(
                databaseBackupPath,
                `${collectionName}.bson`
            );

            const stats = await fs.stat(bsonPath);

            if (!stats.isFile() || stats.size === 0) {
                throw new Error(
                    `Local backup verification failed: ${collectionName}.bson is empty or invalid.`
                );
            }
        }

        console.log(
            "Local MongoDB backup verified successfully.",
            {
                collectionCount: bsonFiles.length,
                collections: bsonFiles
            }
        );

        // 5. Prepare separate Google Drive backup status.
        let cloudBackup = {
            success: false,
            status: "failed",
            fileId: null,
            fileName: null,
            error: null
        };

        try {
            // Keep ZIP outside the source backup folder.
            archivePath = path.join(
                backupRoot,
                `IMS_Database_Backup_${timestamp}.zip`
            );

            // 6. Create ZIP archive.
            const archiveResult = await createBackupArchive(
                backupPath,
                archivePath
            );

            console.log(
                "Backup archive created:",
                archiveResult.archivePath
            );

            // 7. Encrypt and upload to Google Drive.
            const uploadResult =
                await uploadBackupToGoogleDrive(archivePath);

            cloudBackup = {
                success: true,
                status: "uploaded",
                fileId: uploadResult.fileId,
                fileName: uploadResult.fileName,
                error: null
            };

            console.log(
                "Encrypted database backup uploaded to Google Drive:",
                uploadResult.fileName
            );

        } catch (error) {
            // Local backup remains safe if cloud upload fails.
            cloudBackup = {
                success: false,
                status: "failed",
                fileId: null,
                fileName: null,
                error: error.message
            };

            console.error(
                "Google Drive backup failed. Local backup is safe:",
                error.message
            );

        } finally {
            // 8. Remove temporary ZIP archive.
            if (archivePath) {
                try {
                    await fs.unlink(archivePath);

                    console.log(
                        "Temporary ZIP archive removed."
                    );

                } catch (error) {
                    if (error.code !== "ENOENT") {
                        console.error(
                            "Temporary ZIP cleanup failed:",
                            error.message
                        );
                    }
                }
            }
        }

        // 9. Keep only the latest 10 local backups.
        let deletedBackups = [];
        let cleanupWarning = null;

        try {
            const cleanupResult = await cleanupOldBackups(
                backupRoot,
                10,
                [backupPath]
            );

            deletedBackups = cleanupResult.deletedBackups;

        } catch (error) {
            cleanupWarning = error.message;

            console.error(
                "Local backup created, but old backup cleanup failed:",
                error.message
            );
        }

        // 10. Return separate local and cloud statuses.
        return {
            success: true,
            localBackup: {
                success: true,
                status: "completed",
                backupPath,
                verifiedFiles: bsonFiles.length
            },
            cloudBackup,
            deletedBackups,
            cleanupWarning
        };

    } catch (error) {
        throw new Error(
            `Database backup failed: ${error.message}`
        );

    } finally {
        operationLock?.release();
    }
};

export default backupDatabase;
