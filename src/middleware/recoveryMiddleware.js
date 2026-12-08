
import Admin from "../models/adminModel.js";

import {
    getRecoverySession
} from "../utils/recoverySession.js";

export const protectRecovery = async (req, res, next) => {
    try {
        const token = req.headers["x-recovery-token"];

        if (!token) {
            return res.status(401).json({
                success: false,
                message: "Recovery authorization required."
            });
        }

        // Recovery is allowed only when no admin exists.
        const adminExists = await Admin.exists({});

        if (adminExists) {
            return res.status(403).json({
                success: false,
                message: "Recovery is disabled because an admin account already exists."
            });
        }

        const session = getRecoverySession(token);

        if (!session) {
            return res.status(401).json({
                success: false,
                message: "Recovery session is invalid or expired."
            });
        }

        req.recovery = {
            masterKey: session.masterKey,
            token
        };

        next();

    } catch (error) {
        console.error(
            "Recovery middleware error:",
            error.message
        );

        return res.status(500).json({
            success: false,
            message: "Unable to authorize recovery operation."
        });
    }
};
