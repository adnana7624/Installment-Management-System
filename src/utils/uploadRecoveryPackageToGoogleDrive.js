
import { Readable } from "node:stream";

import {
    getGoogleDriveClient
} from "../config/googleDrive.js";

const RECOVERY_FILE_NAME = "IMS_Recovery_Key.json";

const uploadRecoveryPackageToGoogleDrive = async (
    recoveryPackage
) => {
    try {
        if (
            !recoveryPackage ||
            recoveryPackage.version !== 1 ||
            recoveryPackage.algorithm !== "aes-256-gcm" ||
            recoveryPackage.kdf !== "scrypt"
        ) {
            throw new Error("Invalid recovery package.");
        }

        const recoveryBuffer = Buffer.from(
            JSON.stringify(recoveryPackage, null, 2),
            "utf8"
        );

        const drive = await getGoogleDriveClient();

        const folderName =
            process.env.GOOGLE_DRIVE_FOLDER_NAME || "IMS_Backups";

        if (!folderName.trim()) {
            throw new Error("Invalid Google Drive folder name.");
        }

        const escapedFolderName = folderName
            .replace(/\\/g, "\\\\")
            .replace(/'/g, "\\'");

        // Find the existing backup folder.
        const folderResponse = await drive.files.list({
            q: `name = '${escapedFolderName}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
            fields: "files(id, name)",
            pageSize: 100
        });

        let folderId = folderResponse.data.files?.[0]?.id;

        // Create the folder if it does not exist.
        if (!folderId) {
            const folderResult = await drive.files.create({
                requestBody: {
                    name: folderName,
                    mimeType: "application/vnd.google-apps.folder"
                },
                fields: "id, name"
            });

            folderId = folderResult.data.id;
        }

        if (!folderId) {
            throw new Error(
                "Google Drive backup folder could not be found or created."
            );
        }

        // Find an existing recovery package in this folder.
        const existingResponse = await drive.files.list({
            q: `name = '${RECOVERY_FILE_NAME}' and '${folderId}' in parents and trashed = false`,
            fields: "files(id, name, mimeType)",
            pageSize: 100
        });

        const existingFiles = existingResponse.data.files || [];

        if (existingFiles.length > 0) {
            throw new Error(
                "A recovery package already exists. Refusing to replace it."
            );
        }

        const media = {
            mimeType: "application/json",
            body: Readable.from([recoveryBuffer])
        };

        const response = await drive.files.create({
            requestBody: {
                name: RECOVERY_FILE_NAME,
                parents: [folderId]
            },
            media,
            fields: "id, name, size, mimeType, parents"
        });

        const uploadedFile = response.data;

        if (
            !uploadedFile.id ||
            uploadedFile.name !== RECOVERY_FILE_NAME
        ) {
            throw new Error(
                "Google Drive recovery package upload could not be verified."
            );
        }

        if (
            Number(uploadedFile.size) !== recoveryBuffer.length
        ) {
            throw new Error(
                "Recovery package upload size verification failed."
            );
        }

        if (
            uploadedFile.mimeType !== "application/json"
        ) {
            throw new Error(
                "Recovery package has an unexpected file type."
            );
        }

        if (
            !uploadedFile.parents?.includes(folderId)
        ) {
            throw new Error(
                "Recovery package is not in the expected backup folder."
            );
        }

        console.log(
            "Google Drive recovery package uploaded and verified."
        );

        return {
            success: true,
            fileId: uploadedFile.id,
            fileName: uploadedFile.name,
            folderId
        };

    } catch (error) {
        throw new Error(
            `Recovery package upload failed: ${error.message}`
        );
    }
};

export default uploadRecoveryPackageToGoogleDrive;
