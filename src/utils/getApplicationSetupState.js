
import mongoose from "mongoose";

import Admin from "../models/adminModel.js";
import BusinessInfo from "../models/businessInfoModel.js";

const getApplicationSetupState = async () => {
    if (
        mongoose.connection.readyState !== 1 ||
        !mongoose.connection.db
    ) {
        throw new Error("Database connection is not ready.");
    }

    const db = mongoose.connection.db;

    // Count all Admin and BusinessInfo records.
    const [adminCount, businessInfoCount] = await Promise.all([
        Admin.countDocuments({}),
        BusinessInfo.countDocuments({})
    ]);

    // Verify the required primary records.
    const [primaryAdmin, primaryBusinessInfo] = await Promise.all([
        Admin.findOne({ accountKey: "primary" }).select("_id").lean(),
        BusinessInfo.findOne({ settingKey: "primary" }).select("_id").lean()
    ]);

    // Check whether any data exists anywhere in the database.
    const collections = await db
        .listCollections({}, { nameOnly: true })
        .toArray();

    let totalDocuments = 0;

    for (const collection of collections) {
        const count = await db
            .collection(collection.name)
            .countDocuments({});

        totalDocuments += count;
    }

    // A genuinely empty database is eligible for recovery.
    if (
        adminCount === 0 &&
        businessInfoCount === 0 &&
        totalDocuments === 0
    ) {
        return {
            state: "recovery",
            initialized: false,
            nextStep: "recovery"
        };
    }

    // A valid installation must have exactly one primary Admin
    // and exactly one primary BusinessInfo record.
    if (
        adminCount === 1 &&
        businessInfoCount === 1 &&
        primaryAdmin &&
        primaryBusinessInfo
    ) {
        return {
            state: "ready",
            initialized: true,
            nextStep: "login"
        };
    }

    // Any other combination is an incomplete database.
    return {
        state: "incomplete",
        initialized: false,
        nextStep: "blocked"
    };
};

export default getApplicationSetupState;
