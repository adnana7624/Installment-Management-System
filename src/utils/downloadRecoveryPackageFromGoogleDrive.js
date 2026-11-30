
import {
    getGoogleDriveClient
} from "../config/googleDrive.js";

const RECOVERY_FILE_NAME = "IMS_Recovery_Key.json";

const downloadRecoveryPackageFromGoogleDrive = async () => {
    try {
        const drive = await getGoogleDriveClient();

        const folderName =
            process.env.GOOGLE_DRIVE_FOLDER_NAME || "IMS_Backups";

        if (!folderName.trim()) {
            throw new Error("Invalid Google Drive folder name.");
        }

        const escapedFolderName = folderName
            .replace(/\\/g, "\\\\")
            .replace(/'/g, "\\'");

        // Find the configured backup folder.
        const folderResponse = await drive.files.list({
            q: `name = '${escapedFolderName}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
            fields: "files(id, name)",
            pageSize: 100
        });

        const folders = folderResponse.data.files || [];

        if (folders.length !== 1) {
            throw new Error(
                folders.length === 0
                    ? "Google Drive backup folder was not found."
                    : "Multiple backup folders found. Recovery cannot continue."
            );
        }

        const folderId = folders[0].id;

        // Find the recovery package.
        const packageResponse = await drive.files.list({
            q: `name = '${RECOVERY_FILE_NAME}' and '${folderId}' in parents and trashed = false`,
            fields: "files(id, name, mimeType, size)",
            pageSize: 100
        });

        const files = packageResponse.data.files || [];

        if (files.length !== 1) {
            throw new Error(
                files.length === 0
                    ? "Recovery package was not found in Google Drive."
                    : "Multiple recovery packages found. Recovery cannot continue."
            );
        }

        const recoveryFile = files[0];

        if (
            recoveryFile.name !== RECOVERY_FILE_NAME ||
            recoveryFile.mimeType !== "application/json"
        ) {
            throw new Error("Invalid recovery package file.");
        }

        // Prevent unexpectedly large recovery-package downloads.
        const declaredSize = Number(recoveryFile.size);

        if (
            !Number.isSafeInteger(declaredSize) ||
            declaredSize <= 0 ||
            declaredSize > 64 * 1024
        ) {
            throw new Error("Recovery package has an invalid file size.");
        }

        // Download the package.
        const downloadResponse = await drive.files.get(
            {
                fileId: recoveryFile.id,
                alt: "media"
            },
            {
                responseType: "arraybuffer"
            }
        );

        const recoveryBuffer = Buffer.from(
            downloadResponse.data
        );

        if (
            recoveryBuffer.length !== declaredSize ||
            recoveryBuffer.length > 64 * 1024
        ) {
            throw new Error(
                "Downloaded recovery package size verification failed."
            );
        }

        let recoveryPackage;

        try {
            recoveryPackage = JSON.parse(
                recoveryBuffer.toString("utf8")
            );
        } catch {
            throw new Error(
                "Downloaded recovery package is not valid JSON."
            );
        }

        // Validate the package structure.
        if (
            !recoveryPackage ||
            recoveryPackage.version !== 1 ||
            recoveryPackage.algorithm !== "aes-256-gcm" ||
            recoveryPackage.kdf !== "scrypt" ||
            typeof recoveryPackage.salt !== "string" ||
            typeof recoveryPackage.iv !== "string" ||
            typeof recoveryPackage.authTag !== "string" ||
            typeof recoveryPackage.encryptedMasterKey !== "string"
        ) {
            throw new Error("Invalid recovery package structure.");
        }

        console.log(
            "Google Drive recovery package downloaded and verified."
        );

        return {
            success: true,
            fileId: recoveryFile.id,
            fileName: recoveryFile.name,
            recoveryPackage
        };

    } catch (error) {
        throw new Error(
            `Recovery package download failed: ${error.message}`
        );
    }
};

export default downloadRecoveryPackageFromGoogleDrive;
