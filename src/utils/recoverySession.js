
import crypto from "node:crypto";

const SESSION_DURATION_MS = 10 * 60 * 1000;

const recoverySessions = new Map();

export const createRecoverySession = (masterKey) => {
    if (
        !Buffer.isBuffer(masterKey) ||
        masterKey.length !== 32
    ) {
        throw new Error("Invalid recovered master key.");
    }

    const token = crypto.randomBytes(32).toString("hex");

    recoverySessions.set(token, {
        masterKey: Buffer.from(masterKey),
        expiresAt: Date.now() + SESSION_DURATION_MS
    });

    return {
        token,
        expiresAt: new Date(
            Date.now() + SESSION_DURATION_MS
        ).toISOString()
    };
};

export const getRecoverySession = (token) => {
    if (typeof token !== "string") {
        return null;
    }

    const session = recoverySessions.get(token);

    if (!session) {
        return null;
    }

    if (Date.now() >= session.expiresAt) {
        session.masterKey.fill(0);
        recoverySessions.delete(token);

        return null;
    }

    return {
        masterKey: session.masterKey
    };
};

export const deleteRecoverySession = (token) => {
    const session = recoverySessions.get(token);

    if (session) {
        session.masterKey.fill(0);
        recoverySessions.delete(token);
    }
};
