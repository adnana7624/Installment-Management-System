
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import mongoose from "mongoose";

import downloadBackupFromGoogleDrive
    from "./downloadBackupFromGoogleDrive.js";

import extractBackupArchive
    from "./extractBackupArchive.js";

import getRecoveryBackupsFromGoogleDrive
    from "./getRecoveryBackupsFromGoogleDrive.js";

const execFileAsync = promisify(execFile);

const SOURCE_DATABASE = "Installment_Management_System";
const TEST_DATABASE = "IMS_Recovery_Test";

const REQUIRED_COLLECTIONS = [
    "admins",
    "businessinfos",
    "counters",
    "customers",
    "expenses",
    "installments",
    "payments"
];

const MONGORESTORE_PATH =
    "C:\\MongoDB\\DatabaseTools\\mongorestore.exe";

// Verify the restored test database.
const verifyTestDatabase = async () => {
    if (mongoose.connection.readyState !== 1) {
        throw new Error("MongoDB is not connected.");
    }

    const database = mongoose.connection.db;

    if (database.databaseName !== TEST_DATABASE) {
        throw new Error(
            "Recovery test database verification failed."
        );
    }

    const collectionList = await database
        .listCollections({}, { nameOnly: true })
        .toArray();

    const availableCollections = collectionList.map(
        collection => collection.name
    );

    const missingCollections = REQUIRED_COLLECTIONS.filter(
        name => !availableCollections.includes(name)
    );

    if (missingCollections.length) {
        throw new Error(
            `Missing collections: ${missingCollections.join(", ")}`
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

const restoreRecoveryBackupToTestDatabase = async ({
    fileId,
    masterKey
}) => {
    let temporaryDirectory;

    try {
        // 1. Verify recovered master encryption key.
        if (
            !Buffer.isBuffer(masterKey) ||
            masterKey.length !== 32
        ) {
            throw new Error(
                "Invalid recovery session encryption key."
            );
        }

        // 2. Verify MongoDB connection configuration.
        if (!process.env.MONGO_URI) {
            throw new Error("MongoDB URI is missing.");
        }

        const targetUri = new URL(process.env.MONGO_URI);

        if (
            targetUri.protocol !== "mongodb:" &&
            targetUri.protocol !== "mongodb+srv:"
        ) {
            throw new Error("Invalid MongoDB connection URI.");
        }

        const targetDatabase = targetUri.pathname
            .replace(/^\/+/, "")
            .split("/")[0];

        // Never allow this test utility to restore production.
        if (targetDatabase !== TEST_DATABASE) {
            throw new Error(
                "Recovery test restore rejected: target must be IMS_Recovery_Test."
            );
        }

        if (
            mongoose.connection.readyState !== 1 ||
            mongoose.connection.db.databaseName !== TEST_DATABASE
        ) {
            throw new Error(
                "Connected MongoDB database is not the recovery test database."
            );
        }

        // 3. Verify the selected backup belongs to our
        // configured Google Drive backup folder.
        const availableBackups =
            await getRecoveryBackupsFromGoogleDrive();

        const selectedBackup = availableBackups.find(
            backup => backup.fileId === fileId
        );

        if (!selectedBackup) {
            throw new Error(
                "Selected backup was not found in the verified backup list."
            );
        }

        // 4. Download encrypted backup.
        const downloaded =
            await downloadBackupFromGoogleDrive(fileId);

        if (
            downloaded.fileName !== selectedBackup.fileName ||
            downloaded.encryptedSize !== selectedBackup.fileSize
        ) {
            throw new Error(
                "Downloaded backup metadata does not match the selected file."
            );
        }

        // 5. Create temporary extraction directory.
        temporaryDirectory = await fs.mkdtemp(
            path.join(os.tmpdir(), "IMS_Recovery_Test_")
        );

        // 6. Decrypt and extract using recovered master key.
        const extractionResult = await extractBackupArchive(
            downloaded.encryptedBuffer,
            temporaryDirectory,
            masterKey
        );

        if (!extractionResult.success) {
            throw new Error(
                "Backup extraction was unsuccessful."
            );
        }

        // 7. Locate original database backup folder.
        const sourceBackupPath = path.join(
            temporaryDirectory,
            SOURCE_DATABASE
        );

        const sourceStats = await fs.stat(sourceBackupPath);

        if (!sourceStats.isDirectory()) {
            throw new Error(
                "Original database backup folder is missing."
            );
        }

        // 8. Validate all seven BSON files before restoration.
        for (const collection of REQUIRED_COLLECTIONS) {
            const bsonPath = path.join(
                sourceBackupPath,
                `${collection}.bson`
            );

            const stats = await fs.stat(bsonPath);

            if (!stats.isFile() || stats.size === 0) {
                throw new Error(
                    `Invalid or empty backup file: ${collection}.bson`
                );
            }
        }

        // 9. Verify mongorestore executable.
        await fs.access(MONGORESTORE_PATH);

        // 10. Rename the extracted database folder.
        //
        // mongorestore expects a directory matching the
        // database namespace. Without this rename, it sees
        // Installment_Management_System and skips it when
        // the restore namespace is IMS_Recovery_Test.

        const targetBackupPath = path.join(
            temporaryDirectory,
            TEST_DATABASE
        );

        await fs.rename(
            sourceBackupPath,
            targetBackupPath
        );

        console.log(
            "Backup directory prepared for isolated recovery."
        );

        // 11. Restore ONLY into IMS_Recovery_Test.
        console.log(
            "Starting isolated recovery restore into IMS_Recovery_Test..."
        );

        const restoreResult = await execFileAsync(
            MONGORESTORE_PATH,
            [
                `--uri=${targetUri.toString()}`,
                `--nsInclude=${TEST_DATABASE}.*`,
                "--drop",
                "--stopOnError",
                temporaryDirectory
            ],
            {
                windowsHide: true,
                maxBuffer: 20 * 1024 * 1024
            }
        );

        console.log(
            "Isolated recovery restore command completed."
        );

        console.log(restoreResult.stdout || "");
        console.log(restoreResult.stderr || "");

        // 12. Verify all seven collections and original admin.
        const verification = await verifyTestDatabase();

        return {
            success: true,
            fileName: downloaded.fileName,
            sourceDatabase: SOURCE_DATABASE,
            restoredDatabase: TEST_DATABASE,
            verification
        };

    } catch (error) {
        throw new Error(
            `Isolated recovery restore failed: ${error.message}`
        );

    } finally {
        // 13. Delete temporary decrypted backup files.
        if (temporaryDirectory) {
            await fs.rm(temporaryDirectory, {
                recursive: true,
                force: true
            }).catch(error => {
                console.error(
                    "Temporary recovery cleanup failed:",
                    error.message
                );
            });
        }
    }
};

export default restoreRecoveryBackupToTestDatabase;
