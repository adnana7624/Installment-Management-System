
import dotenv from "dotenv";
import readline from "node:readline/promises";
import mongoose from "mongoose";

import {
    getGoogleDriveClient
} from "../config/googleDrive.js";

import {
    unwrapMasterKey
} from "../utils/recoveryKey.js";

dotenv.config();

const RECOVERY_FILE_NAME = "IMS_Recovery_Key.json";

const verifyRealRecoveryPackage = async () => {
    const terminal = readline.createInterface({
        input: process.stdin,
        output: process.stdout
    });

    try {
        console.log("\nStarting real recovery package verification...\n");

        // Validate the current master encryption key.
        const keyHex = process.env.BACKUP_ENCRYPTION_KEY;

        if (!keyHex || !/^[a-fA-F0-9]{64}$/.test(keyHex)) {
            throw new Error("Invalid BACKUP_ENCRYPTION_KEY configuration.");
        }

        const originalMasterKey = Buffer.from(keyHex, "hex");

        // Get Google Drive access.
        const drive = await getGoogleDriveClient();

        const folderName =
            process.env.GOOGLE_DRIVE_FOLDER_NAME || "IMS_Backups";

        if (!folderName.trim()) {
            throw new Error("Google Drive folder name is invalid.");
        }

        const escapedFolderName = folderName
            .replace(/\\/g, "\\\\")
            .replace(/'/g, "\\'");

        // Find the configured Google Drive folder.
        const folderResponse = await drive.files.list({
            q: `name = '${escapedFolderName}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
            fields: "files(id, name)",
            pageSize: 100
        });

        const folders = folderResponse.data.files || [];

        if (folders.length !== 1) {
            throw new Error(
                `Expected exactly one backup folder named "${folderName}", found ${folders.length}.`
            );
        }

        const folderId = folders[0].id;

        console.log("Google Drive backup folder verified.");

        // Find the real recovery package.
        const packageResponse = await drive.files.list({
            q: `name = '${RECOVERY_FILE_NAME}' and '${folderId}' in parents and trashed = false`,
            fields: "files(id, name, size, mimeType, parents)",
            pageSize: 100
        });

        const packages = packageResponse.data.files || [];

        if (packages.length !== 1) {
            throw new Error(
                `Expected exactly one recovery package, found ${packages.length}.`
            );
        }

        const recoveryFile = packages[0];

        if (
            recoveryFile.name !== RECOVERY_FILE_NAME ||
            recoveryFile.mimeType !== "application/json" ||
            !recoveryFile.parents?.includes(folderId)
        ) {
            throw new Error(
                "Recovery package metadata is invalid."
            );
        }

        console.log("Real recovery package found.");
        console.log("File name:", recoveryFile.name);

        // Ask for the recovery code without printing it.
        const recoveryCode = await terminal.question(
            "\nEnter your saved recovery code: "
        );

        if (!recoveryCode.trim()) {
            throw new Error("Recovery code cannot be empty.");
        }

        // Download the actual package from Google Drive.
        const downloadResponse = await drive.files.get(
            {
                fileId: recoveryFile.id,
                alt: "media"
            },
            {
                responseType: "arraybuffer"
            }
        );

        const downloadedBuffer = Buffer.from(
            downloadResponse.data
        );

        if (
            Number(recoveryFile.size) !== downloadedBuffer.length
        ) {
            throw new Error(
                "Downloaded recovery package size does not match Google Drive metadata."
            );
        }

        const downloadedPackage = JSON.parse(
            downloadedBuffer.toString("utf8")
        );

        console.log("Recovery package downloaded successfully.");

        // Recover the original master key.
        const recoveredMasterKey = await unwrapMasterKey(
            downloadedPackage,
            recoveryCode
        );

        // Compare it with the current master encryption key.
        if (!recoveredMasterKey.equals(originalMasterKey)) {
            throw new Error(
                "Recovered master key does not match the current BACKUP_ENCRYPTION_KEY."
            );
        }

        console.log("\n========================================");
        console.log("REAL RECOVERY PACKAGE VERIFIED");
        console.log("========================================");

        console.log("PASS: Google Drive package downloaded.");
        console.log("PASS: Recovery code successfully unlocked the package.");
        console.log("PASS: Recovered master key matches the original master key.");

        console.log(
            "\nYour real recovery package passed verification."
        );

    } catch (error) {
        console.error(
            "\nRecovery verification failed:",
            error.message
        );

        process.exitCode = 1;

    } finally {
        terminal.close();
        await mongoose.disconnect();
    }
};

verifyRealRecoveryPackage();
