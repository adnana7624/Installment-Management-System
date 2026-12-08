
import { google } from "googleapis";
import fs from "node:fs/promises";
import crypto from "node:crypto";
import { storageDirectory } from "./appPaths.js";

// Use the central application storage directory.
const tokenDirectory = storageDirectory;
const tokenPath = `${tokenDirectory}/google-drive-tokens.json`;

const OAUTH_STATE_DURATION = 10 * 60 * 1000;

const oauthStates = new Map();

// Create Google OAuth client.
export const createGoogleOAuthClient = () => {
    return new google.auth.OAuth2(
        process.env.GOOGLE_CLIENT_ID,
        process.env.GOOGLE_CLIENT_SECRET,
        process.env.GOOGLE_REDIRECT_URI
    );
};

// Remove expired OAuth states.
const cleanupExpiredOAuthStates = () => {
    const now = Date.now();

    for (const [state, data] of oauthStates.entries()) {
        if (now >= data.expiresAt) {
            oauthStates.delete(state);
        }
    }
};

// Generate Google authorization URL.
// flow can be "normal" or "recovery".
export const generateGoogleAuthUrl = (flow = "normal") => {
    if (!["normal", "recovery"].includes(flow)) {
        throw new Error("Invalid Google authorization flow.");
    }

    cleanupExpiredOAuthStates();

    const oauth2Client = createGoogleOAuthClient();

    const state = crypto.randomBytes(32).toString("hex");

    oauthStates.set(state, {
        flow,
        expiresAt: Date.now() + OAUTH_STATE_DURATION
    });

    const authUrl = oauth2Client.generateAuthUrl({
        access_type: "offline",
        prompt: "consent",
        scope: [
            "https://www.googleapis.com/auth/drive.file"
        ],
        state
    });

    return authUrl;
};

// Verify OAuth state, exchange authorization code,
// and save Google tokens.
export const saveGoogleTokens = async (code, state) => {
    cleanupExpiredOAuthStates();

    const stateData = oauthStates.get(state);

    if (!stateData) {
        throw new Error(
            "Google authorization state is invalid or expired."
        );
    }

    // Consume state before exchanging the authorization code.
    oauthStates.delete(state);

    const oauth2Client = createGoogleOAuthClient();

    const { tokens } = await oauth2Client.getToken(code);

    await fs.mkdir(tokenDirectory, {
        recursive: true
    });

    await fs.writeFile(
        tokenPath,
        JSON.stringify(tokens, null, 2),
        {
            encoding: "utf8",
            mode: 0o600
        }
    );

    return {
        tokens,
        flow: stateData.flow
    };
};

// Check whether Google Drive is connected.
export const isGoogleDriveConnected = async () => {
    try {
        await fs.access(tokenPath);
        return true;
    } catch {
        return false;
    }
};

// Get authorized Google Drive client.
export const getGoogleDriveClient = async () => {
    const oauth2Client = createGoogleOAuthClient();

    const tokenData = await fs.readFile(
        tokenPath,
        "utf8"
    );

    const tokens = JSON.parse(tokenData);

    oauth2Client.setCredentials(tokens);

    // Save refreshed access tokens.
    oauth2Client.on("tokens", async (newTokens) => {
        try {
            const updatedTokens = {
                ...tokens,
                ...newTokens
            };

            await fs.writeFile(
                tokenPath,
                JSON.stringify(updatedTokens, null, 2),
                {
                    encoding: "utf8",
                    mode: 0o600
                }
            );
        } catch (error) {
            console.error(
                "Google token update failed:",
                error.message
            );
        }
    });

    return google.drive({
        version: "v3",
        auth: oauth2Client
    });
};
