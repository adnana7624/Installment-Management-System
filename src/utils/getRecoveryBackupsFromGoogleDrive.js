
import { getGoogleDriveClient } from "../config/googleDrive.js";

const getRecoveryBackupsFromGoogleDrive = async () => {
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
                    : "Multiple backup folders found."
            );
        }

        const folderId = folders[0].id;

        let backups = [];
        let pageToken;

        do {
            const response = await drive.files.list({
                q: `'${folderId}' in parents and name contains 'IMS_Database_Backup_' and name contains '.zip.enc' and trashed = false`,
                fields: "nextPageToken, files(id, name, mimeType, size, createdTime)",
                pageSize: 100,
                orderBy: "createdTime desc",
                ...(pageToken ? { pageToken } : {})
            });

            backups.push(...(response.data.files || []));
            pageToken = response.data.nextPageToken;
        } while (pageToken);

        const validBackups = backups
            .filter(file =>
                /^IMS_Database_Backup_.+\.zip\.enc$/.test(file.name) &&
                Number.isSafeInteger(Number(file.size)) &&
                Number(file.size) > 0
            )
            .map(file => ({
                fileId: file.id,
                fileName: file.name,
                fileSize: Number(file.size),
                createdAt: file.createdTime
            }));

        console.log(
            `Found ${validBackups.length} encrypted IMS backup(s) in Google Drive.`
        );

        return validBackups;

    } catch (error) {
        throw new Error(
            `Google Drive backup listing failed: ${error.message}`
        );
    }
};

export default getRecoveryBackupsFromGoogleDrive;
