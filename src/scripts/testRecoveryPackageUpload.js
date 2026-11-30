
import dotenv from "dotenv";
import crypto from "node:crypto";

import {
    generateRecoveryCode,
    wrapMasterKey
} from "../utils/recoveryKey.js";

import {
    getGoogleDriveClient
} from "../config/googleDrive.js";

import uploadRecoveryPackageToGoogleDrive
    from "../utils/uploadRecoveryPackageToGoogleDrive.js";

dotenv.config();

const testRecoveryPackageUpload = async () => {
    const originalFolderName =
        process.env.GOOGLE_DRIVE_FOLDER_NAME;

    const testFolderName =
        `IMS_Recovery_Test_${crypto.randomUUID()}`;

    let drive;

    try {
        console.log("Starting recovery upload test...\n");

        // Use a separate temporary Google Drive folder.
        process.env.GOOGLE_DRIVE_FOLDER_NAME =
            testFolderName;

        // Generate temporary test credentials.
        const masterKey = crypto.randomBytes(32);
        const recoveryCode = generateRecoveryCode();

        const recoveryPackage = await wrapMasterKey(
            masterKey,
            recoveryCode
        );

        console.log("Temporary recovery package generated.");

        // Upload the package.
        const result =
            await uploadRecoveryPackageToGoogleDrive(
                recoveryPackage
            );

        if (!result.success || !result.fileId) {
            throw new Error("Recovery package upload failed.");
        }

        console.log("PASS: Recovery package uploaded.");
        console.log("Uploaded file:", result.fileName);
        console.log("Temporary folder:", testFolderName);

        // Verify the uploaded file can be retrieved.
        drive = await getGoogleDriveClient();

        const fileResponse = await drive.files.get({
            fileId: result.fileId,
            fields: "id, name, size, mimeType, parents"
        });

        if (
            fileResponse.data.name !== "IMS_Recovery_Key.json" ||
            fileResponse.data.mimeType !== "application/json" ||
            !fileResponse.data.parents?.includes(result.folderId)
        ) {
            throw new Error(
                "Uploaded recovery package verification failed."
            );
        }

        console.log("PASS: Uploaded package metadata verified.");

        // Download and compare the uploaded package.
        const downloadResponse = await drive.files.get(
            {
                fileId: result.fileId,
                alt: "media"
            },
            {
                responseType: "arraybuffer"
            }
        );

        const downloadedPackage = JSON.parse(
            Buffer.from(downloadResponse.data).toString("utf8")
        );

        const downloadedMasterKey =
            await (async () => {
                const { unwrapMasterKey } =
                    await import("../utils/recoveryKey.js");

                return unwrapMasterKey(
                    downloadedPackage,
                    recoveryCode
                );
            })();

        if (!masterKey.equals(downloadedMasterKey)) {
            throw new Error(
                "Downloaded recovery package did not recover the original master key."
            );
        }

        console.log(
            "PASS: Downloaded package recovered the original master key."
        );

        console.log("\nAll recovery upload tests passed.");

    } catch (error) {
        console.error(
            "\nRecovery upload test failed:",
            error.message
        );

        process.exitCode = 1;

    } finally {
        // Restore the real folder setting.
        if (originalFolderName === undefined) {
            delete process.env.GOOGLE_DRIVE_FOLDER_NAME;
        } else {
            process.env.GOOGLE_DRIVE_FOLDER_NAME =
                originalFolderName;
        }

        // Remove only the uniquely named temporary test folder.
        try {
            drive ??= await getGoogleDriveClient();

            const escapedName = testFolderName
                .replace(/\\/g, "\\\\")
                .replace(/'/g, "\\'");

            const folders = await drive.files.list({
                q: `name = '${escapedName}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
                fields: "files(id, name)",
                pageSize: 100
            });

            for (const folder of folders.data.files || []) {
                const files = await drive.files.list({
                    q: `'${folder.id}' in parents and trashed = false`,
                    fields: "files(id, name)",
                    pageSize: 100
                });

                for (const file of files.data.files || []) {
                    await drive.files.delete({
                        fileId: file.id
                    });
                }

                await drive.files.delete({
                    fileId: folder.id
                });
            }

            console.log("Temporary Google Drive test data cleaned up.");

        } catch (cleanupError) {
            console.error(
                "WARNING: Temporary test cleanup failed:",
                cleanupError.message
            );

            console.error(
                "Check Google Drive for the uniquely named folder:",
                testFolderName
            );

            process.exitCode = 1;
        }
    }
};

testRecoveryPackageUpload();
