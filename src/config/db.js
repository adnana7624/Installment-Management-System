
import mongoose from "mongoose";

const connectDB = async () => {
    const mongoURI = process.env.MONGO_URI;

    if (!mongoURI) {
        throw new Error(
            "MONGO_URI is missing. MongoDB cannot be started."
        );
    }

    let parsedURI;

    try {
        parsedURI = new URL(mongoURI);
    } catch {
        throw new Error(
            "MONGO_URI is invalid. Check the MongoDB connection configuration."
        );
    }

    // IMS desktop application must use its local MongoDB service.
    const allowedHosts = [
        "127.0.0.1",
        "localhost",
        "::1",
        "[::1]"
    ];

    if (
        parsedURI.protocol !== "mongodb:" ||
        !allowedHosts.includes(parsedURI.hostname)
    ) {
        throw new Error(
            "Invalid MongoDB configuration. IMS requires a local MongoDB connection."
        );
    }

    const databaseName = parsedURI.pathname
        .replace(/^\/+/, "")
        .split("/")[0];

    if (!databaseName) {
        throw new Error(
            "MongoDB database name is missing from MONGO_URI."
        );
    }

    try {
        await mongoose.connect(mongoURI, {
            serverSelectionTimeoutMS: 15000,
            connectTimeoutMS: 15000,
            autoIndex: process.env.NODE_ENV !== "production"
        });

        console.log("MongoDB connected successfully.");
        console.log(`Database: ${mongoose.connection.name}`);
        console.log(`MongoDB host: ${mongoose.connection.host}`);

    } catch (error) {
        console.error(
            "MongoDB connection failed. Check that the IMS MongoDB service is running and its configuration is correct."
        );

        throw new Error(
            "Unable to connect to the local IMS MongoDB database."
        );
    }
};

export default connectDB;
