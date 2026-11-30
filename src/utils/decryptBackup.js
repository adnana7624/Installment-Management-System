
import crypto from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;

const getEncryptionKey = (masterKey = null) => {
    // Use an explicitly supplied recovered master key.
    if (masterKey !== null) {
        if (
            !Buffer.isBuffer(masterKey) ||
            masterKey.length !== 32
        ) {
            throw new Error(
                "Master encryption key must be a 32-byte Buffer."
            );
        }

        return masterKey;
    }

    // Preserve compatibility with existing backups.
    const keyHex = process.env.BACKUP_ENCRYPTION_KEY;

    if (
        !keyHex ||
        !/^[a-fA-F0-9]{64}$/.test(keyHex)
    ) {
        throw new Error(
            "BACKUP_ENCRYPTION_KEY must be a valid 32-byte hexadecimal key."
        );
    }

    return Buffer.from(keyHex, "hex");
};

const decryptBackup = (
    encryptedBuffer,
    masterKey = null
) => {
    if (!Buffer.isBuffer(encryptedBuffer)) {
        throw new Error(
            "Encrypted backup must be a Buffer."
        );
    }

    const minimumLength =
        IV_LENGTH + AUTH_TAG_LENGTH + 1;

    if (encryptedBuffer.length < minimumLength) {
        throw new Error(
            "Invalid or incomplete encrypted backup file."
        );
    }

    const key = getEncryptionKey(masterKey);

    const iv = encryptedBuffer.subarray(
        0,
        IV_LENGTH
    );

    const authTag = encryptedBuffer.subarray(
        IV_LENGTH,
        IV_LENGTH + AUTH_TAG_LENGTH
    );

    const encryptedData = encryptedBuffer.subarray(
        IV_LENGTH + AUTH_TAG_LENGTH
    );

    const decipher = crypto.createDecipheriv(
        ALGORITHM,
        key,
        iv
    );

    decipher.setAuthTag(authTag);

    return Buffer.concat([
        decipher.update(encryptedData),
        decipher.final()
    ]);
};

export default decryptBackup;
