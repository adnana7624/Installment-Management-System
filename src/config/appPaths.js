import path from "node:path";
import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Backend root directory.
export const backendRoot = path.resolve(__dirname, "../..");

// Installed application data directory.
// When IMS_DATA_DIR is not configured, existing development paths remain in use.
const configuredDataDirectory = process.env.IMS_DATA_DIR?.trim();

export const dataDirectory = configuredDataDirectory
    ? path.resolve(backendRoot, configuredDataDirectory)
    : backendRoot;

// Persistent storage: Google tokens, recovery package and maintenance status.
export const storageDirectory = process.env.IMS_STORAGE_DIR?.trim()
    ? path.resolve(backendRoot, process.env.IMS_STORAGE_DIR.trim())
    : configuredDataDirectory
        ? path.join(dataDirectory, "storage")
        : path.join(backendRoot, "storage");

// Backup directory.
// Preserve the existing D:\IMS_Backups location during development.
export const backupDirectory = process.env.BACKUP_PATH?.trim()
    ? path.resolve(process.env.BACKUP_PATH.trim())
    : configuredDataDirectory
        ? path.join(dataDirectory, "Backups")
        : "D:\\IMS_Backups";

// Other persistent application directories.
export const logsDirectory = path.join(dataDirectory, "logs");
export const configDirectory = path.join(dataDirectory, "config");

// MongoDB Database Tools directory.
// The installer will configure this for the installed application.
export const mongoToolsDirectory = process.env.MONGODB_TOOLS_DIR?.trim()
    ? path.resolve(process.env.MONGODB_TOOLS_DIR.trim())
    : "C:\\MongoDB\\DatabaseTools";

export const mongodumpPath = path.join(
    mongoToolsDirectory,
    "mongodump.exe"
);

export const mongorestorePath = path.join(
    mongoToolsDirectory,
    "mongorestore.exe"
);

// Create application directories when explicitly requested by startup code.
export const ensureAppDirectories = async () => {
    const directories = [
        storageDirectory,
        backupDirectory,
        logsDirectory,
        configDirectory
    ];

    for (const directory of directories) {
        await fs.mkdir(directory, {
            recursive: true
        });
    }
};
