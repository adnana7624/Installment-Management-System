import "dotenv/config";
import fs from "node:fs/promises";
import path from "node:path";
import {
    storageDirectory
} from "../config/appPaths.js";
import readline from "node:readline/promises";
import mongoose from "mongoose";

import connectDB from "../config/db.js";
import Admin from "../models/adminModel.js";

import {
    generateRecoveryCode,
    wrapMasterKey,
    unwrapMasterKey
} from "../utils/recoveryKey.js";

import {
    getGoogleDriveClient
} from "../config/googleDrive.js";

import uploadRecoveryPackageToGoogleDrive
    from "../utils/uploadRecoveryPackageToGoogleDrive.js";
const STORAGE_DIRECTORY = storageDirectory;

const LOCAL_PACKAGE_PATH = path.join(
    STORAGE_DIRECTORY,
    "recovery-key-package.json"
);

const DRIVE_PACKAGE_NAME = "IMS_Recovery_Key.json";

const getMasterKey = () => {
    const keyHex = process.env.BACKUP_ENCRYPTION_KEY;

    if (!keyHex || !/^[a-fA-F0-9]{64}$/.test(keyHex)) {
        throw new Error(
            "BACKUP_ENCRYPTION_KEY must be a valid 32-byte hexadecimal key."
        );
    }

    return Buffer.from(keyHex, "hex");
};

const findExistingDrivePackage = async () => {
    const drive = await getGoogleDriveClient();

    const response = await drive.files.list({
        q: `name = '${DRIVE_PACKAGE_NAME}' and trashed = false`,
        fields: "files(id,name,mimeType)",
        pageSize: 100
    });

    return response.data.files || [];
};

const saveLocalPackage = async (recoveryPackage) => {
    await fs.mkdir(STORAGE_DIRECTORY, {
        recursive: true
    });

    await fs.writeFile(
        LOCAL_PACKAGE_PATH,
        JSON.stringify(recoveryPackage, null, 2),
        {
            encoding: "utf8",
            flag: "wx",
            mode: 0o600
        }
    );
};

const readLocalPackage = async () => {
    try {
        const content = await fs.readFile(
            LOCAL_PACKAGE_PATH,
            "utf8"
        );

        return JSON.parse(content);

    } catch (error) {
        if (error.code === "ENOENT") {
            return null;
        }

        throw error;
    }
};

const initializeRecovery = async () => {
    const terminal = readline.createInterface({
        input: process.stdin,
        output: process.stdout
    });

    try {
        console.log("\nStarting recovery initialization...\n");

        await connectDB();

        // Confirm that the original primary admin exists.
        const adminCount = await Admin.countDocuments();

        const primaryAdmin = await Admin.findOne({
            accountKey: "primary"
        });

        if (adminCount !== 1 || !primaryAdmin) {
            throw new Error(
                "Expected exactly one primary admin account. Recovery initialization stopped."
            );
        }

        console.log("Primary admin account verified.");

        const masterKey = getMasterKey();

        // Never initialize a second recovery package.
        const existingDrivePackages =
            await findExistingDrivePackage();

        if (existingDrivePackages.length > 0) {
            throw new Error(
                "A recovery package already exists in Google Drive. Initialization stopped to protect the existing recovery code."
            );
        }

        let recoveryPackage = await readLocalPackage();

        let recoveryCode;

        if (recoveryPackage) {
            console.log(
                "\nAn existing local recovery package was found."
            );

            console.log(
                "Enter the original recovery code to verify and continue the pending upload.\n"
            );

            recoveryCode = await terminal.question(
                "Recovery code: "
            );

            const recoveredMasterKey = await unwrapMasterKey(
                recoveryPackage,
                recoveryCode
            );

            if (!recoveredMasterKey.equals(masterKey)) {
                throw new Error(
                    "The recovery code does not match the current master encryption key."
                );
            }

            console.log(
                "\nExisting recovery package verified."
            );

        } else {
            recoveryCode = generateRecoveryCode();

            recoveryPackage = await wrapMasterKey(
                masterKey,
                recoveryCode
            );

            console.log("\n========================================");
            console.log("       YOUR BUSINESS RECOVERY CODE");
            console.log("========================================\n");

            console.log(recoveryCode);

            console.log("\n========================================");

            console.log(
                "\nSave this code outside your laptop and separately from Google Drive."
            );

            console.log(
                "You will need this exact code if the laptop is lost or damaged."
            );

            const confirmation = await terminal.question(
                "\nRe-enter the recovery code you saved: "
            );

            if (confirmation !== recoveryCode) {
                throw new Error(
                    "Recovery code confirmation failed. Nothing was saved or uploaded."
                );
            }

            // Save the wrapped package only after code confirmation.
            await saveLocalPackage(recoveryPackage);

            console.log(
                "\nLocal encrypted recovery package saved."
            );
        }

        // Upload the same package. The uploader must refuse overwrites.
        console.log("\nUploading recovery package to Google Drive...");

        const uploadResult =
            await uploadRecoveryPackageToGoogleDrive(
                recoveryPackage
            );

        if (!uploadResult?.success) {
            throw new Error(
                "Google Drive recovery package upload was not confirmed."
            );
        }

        console.log("\n========================================");
        console.log("RECOVERY INITIALIZATION SUCCESSFUL");
        console.log("========================================");

        console.log("Google Drive file:", uploadResult.fileName);
        console.log("Google Drive file ID:", uploadResult.fileId);
        console.log("Local package:", LOCAL_PACKAGE_PATH);

        console.log(
            "\nKeep your recovery code somewhere safe outside this laptop."
        );

        console.log(
            "Do not delete the local package or change BACKUP_ENCRYPTION_KEY."
        );

    } catch (error) {
        console.error(
            "\nRecovery initialization failed:",
            error.message
        );

        console.log(
            "\nIf an upload failed after the local package was saved, rerun this script and enter the same recovery code."
        );

        process.exitCode = 1;

    } finally {
        terminal.close();
        await mongoose.disconnect();
    }
};

initializeRecovery();
