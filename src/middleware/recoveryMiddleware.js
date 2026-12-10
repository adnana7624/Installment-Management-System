
import getApplicationSetupState
    from "../utils/getApplicationSetupState.js";

import {
    getRecoverySession
} from "../utils/recoverySession.js";

export const protectRecovery = async (req, res, next) => {
    try {
        const setupState = await getApplicationSetupState();

        // Never allow recovery over an incomplete database.
        if (setupState.state === "incomplete") {
            return res.status(409).json({
                success: false,
                state: "incomplete",
                message:
                    "Recovery is blocked because the database contains existing or incomplete business data."
            });
        }

        // Never restore over an initialized business.
        if (setupState.state === "ready") {
            return res.status(403).json({
                success: false,
                state: "ready",
                message:
                    "Recovery is disabled because the business is already initialized."
            });
        }

        const token = req.headers["x-recovery-token"];

        if (!token) {
            return res.status(401).json({
                success: false,
                message:
                    "Recovery authorization required."
            });
        }

        const session = getRecoverySession(token);

        if (!session) {
            return res.status(401).json({
                success: false,
                message:
                    "Recovery session is invalid or expired."
            });
        }

        req.recovery = {
            masterKey: session.masterKey,
            token
        };

        return next();

    } catch (error) {
        console.error(
            "Recovery middleware error:",
            error.message
        );

        return res.status(503).json({
            success: false,
            message:
                "Unable to authorize recovery operation."
        });
    }
};
