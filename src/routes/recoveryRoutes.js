
import express from "express";

import {
    connectRecoveryGoogleDrive,
    verifyRecoveryCode,
    getRecoveryBackups,
    restoreRecoveryBackupTest,
    restoreRecoveryBackup
} from "../controllers/recoveryController.js";

import {
    protectRecovery
} from "../middleware/recoveryMiddleware.js";

const router = express.Router();

router.get(
    "/google/connect",
    connectRecoveryGoogleDrive
);

router.post(
    "/verify",
    verifyRecoveryCode
);

router.get(
    "/backups",
    protectRecovery,
    getRecoveryBackups
);

router.post(
    "/restore-test/:fileId",
    protectRecovery,
    restoreRecoveryBackupTest
);

router.post(
    "/restore/:fileId",
    protectRecovery,
    restoreRecoveryBackup
);

export default router;
