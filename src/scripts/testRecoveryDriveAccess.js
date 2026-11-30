
import dotenv from "dotenv";

import {
    getGoogleDriveClient
} from "../config/googleDrive.js";

dotenv.config();

const testRecoveryDriveAccess = async () => {
    try {
        console.log("Checking Google Drive connection...\n");

        const drive = await getGoogleDriveClient();

        const folderName =
            process.env.GOOGLE_DRIVE_FOLDER_NAME || "IMS_Backups";

        if (!folderName.trim()) {
            throw new Error("Google Drive folder name is invalid.");
        }

        const escapedFolderName = folderName
            .replace(/\\/g, "\\\\")
            .replace(/'/g, "\\'");

        const response = await drive.files.list({
            q: `name = '${escapedFolderName}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
            fields: "files(id, name, mimeType)",
            pageSize: 100
        });

        const folders = response.data.files || [];

        if (folders.length === 0) {
            console.log(
                "Google Drive is connected, but the backup folder does not exist yet."
            );
            console.log(
                "The recovery uploader can create it when needed."
            );
        } else {
            console.log("Backup folder access verified.");

            for (const folder of folders) {
                console.log({
                    name: folder.name,
                    id: folder.id
                });
            }
        }

        console.log("\nGoogle Drive access test passed.");

    } catch (error) {
        console.error(
            "\nGoogle Drive access test failed:",
            error.message
        );

        process.exitCode = 1;
    }
};

testRecoveryDriveAccess();
