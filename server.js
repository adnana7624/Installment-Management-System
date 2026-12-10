
import "dotenv/config";

import express from "express";
import cors from "cors";
import mongoose from "mongoose";

import {
    ensureAppDirectories
} from "./src/config/appPaths.js";

import connectDB from "./src/config/db.js";
import startBackupScheduler from "./src/utils/backupScheduler.js";

import authRoutes from "./src/routes/authRoutes.js";
import installmentRoutes from "./src/routes/installmentRoutes.js";
import paymentRoutes from "./src/routes/paymentRoutes.js";
import expenseRoutes from "./src/routes/expenseRoutes.js";
import dashboardRoutes from "./src/routes/dashboardRoutes.js";
import reportRoutes from "./src/routes/reportRoutes.js";
import backupRoutes from "./src/routes/backupRoutes.js";
import businessInfoRoutes from "./src/routes/businessInfoRoutes.js";
import setupRoutes from "./src/routes/setupRoutes.js";
import recoveryRoutes from "./src/routes/recoveryRoutes.js";

import {
    maintenanceMiddleware
} from "./src/middleware/maintenanceMode.js";

// ============================================
// Application Configuration
// ============================================

const app = express();

const port = Number(process.env.PORT) || 3000;

const isProduction = process.env.NODE_ENV === "production";

const allowedOrigins = (
    process.env.IMS_ALLOWED_ORIGINS ||
    (isProduction ? "" : "http://localhost:5173")
)
    .split(",")
    .map(origin => origin.trim())
    .filter(Boolean);

// ============================================
// CORS Configuration
// ============================================

app.use(cors({
    origin: (origin, callback) => {
        // Requests without an Origin header are permitted.
        // This supports local tools and non-browser clients.

        if (!origin) {
            return callback(null, true);
        }

        if (allowedOrigins.includes(origin)) {
            return callback(null, true);
        }

        return callback(null, false);
    }
}));

app.use(express.json());
app.use(maintenanceMiddleware);

// ============================================
// API Routes
// ============================================

app.use("/api/v1/auth", authRoutes);
app.use("/api/v1/installments", installmentRoutes);
app.use("/api/v1/payments", paymentRoutes);
app.use("/api/v1/expenses", expenseRoutes);
app.use("/api/v1/dashboard", dashboardRoutes);
app.use("/api/v1/reports", reportRoutes);
app.use("/api/v1/backups", backupRoutes);
app.use("/api/v1/business-info", businessInfoRoutes);
app.use("/api/v1/setup", setupRoutes);
app.use("/api/v1/recovery", recoveryRoutes);

// ============================================
// Health Check
// ============================================

app.get("/", (req, res) => {
    return res.status(200).json({
        success: true,
        message: "IMS application running successfully"
    });
});

// ============================================
// Server Lifecycle
// ============================================

let httpServer = null;
let schedulerTask = null;
let shuttingDown = false;

const shutdown = async (signal) => {
    if (shuttingDown) {
        return;
    }

    shuttingDown = true;

    console.log(
        `\n${signal} received. Starting application shutdown...`
    );

    try {
        // Stop future scheduled backups.
        if (schedulerTask) {
            schedulerTask.stop();

            console.log(
                "Backup scheduler stopped."
            );
        }

        // Stop accepting new HTTP requests and wait
        // for existing requests to finish.
        if (httpServer?.listening) {
            await new Promise((resolve, reject) => {
                httpServer.close(error => {
                    if (error) {
                        reject(error);
                    } else {
                        resolve();
                    }
                });
            });

            console.log(
                "HTTP server closed."
            );
        }

        // Disconnect MongoDB after HTTP requests finish.
        if (mongoose.connection.readyState !== 0) {
            await mongoose.disconnect();

            console.log(
                "MongoDB disconnected."
            );
        }

        console.log(
            "IMS application shutdown completed."
        );

        process.exitCode = 0;

    } catch (error) {
        console.error(
            "Application shutdown error:",
            error.message
        );

        process.exitCode = 1;
    }
};

// Windows and other operating systems.
process.on("SIGINT", () => {
    shutdown("SIGINT");
});

process.on("SIGTERM", () => {
    shutdown("SIGTERM");
});

// ============================================
// Start Application
// ============================================

const startServer = async () => {
    try {
        await ensureAppDirectories();

        console.log(
            "Application directories initialized."
        );

        await connectDB();

        console.log(
            "MongoDB connected successfully."
        );

        httpServer = app.listen(port, () => {
            console.log(
                `IMS backend running on port ${port}.`
            );

            console.log(
                `Environment: ${process.env.NODE_ENV || "development"}`
            );

            // Start the scheduler once the server is listening.
            startBackupScheduler()
                .then(task => {
                    schedulerTask = task;

                    // Handle shutdown requested while the scheduler
                    // was performing its startup backup check.
                    if (shuttingDown && schedulerTask) {
                        schedulerTask.stop();
                    }
                })
                .catch(error => {
                    console.error(
                        "Backup scheduler initialization failed:",
                        error.message
                    );
                });
        });

        httpServer.on("error", error => {
            console.error(
                "HTTP server error:",
                error.message
            );
        });

    } catch (error) {
        console.error(
            "Application startup failed:",
            error.message
        );

        process.exitCode = 1;
    }
};

startServer();
