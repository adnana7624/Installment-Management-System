
import getApplicationSetupState
    from "../utils/getApplicationSetupState.js";

export const getSetupStatus = async (req, res) => {
    try {
        const setupState = await getApplicationSetupState();

        if (setupState.state === "incomplete") {
            return res.status(200).json({
                success: true,
                initialized: false,
                state: "incomplete",
                nextStep: "blocked",
                message:
                    "The database contains incomplete business setup data. Automatic setup and recovery are blocked. Please contact support."
            });
        }

        return res.status(200).json({
            success: true,
            initialized: setupState.initialized,
            state: setupState.state,
            nextStep: setupState.nextStep
        });

    } catch (error) {
        console.error(
            "Setup status error:",
            error.message
        );

        return res.status(503).json({
            success: false,
            message:
                "Unable to check application setup status."
        });
    }
};
