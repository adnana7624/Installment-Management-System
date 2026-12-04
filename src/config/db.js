// import mongoose from "mongoose";

// const connectDB = async() =>{
//     try {
//         await mongoose.connect(process.env.MONGO_URI)
//         console.log("mongodb connect successfully")
//     } catch (error) {
//         console.log("mongodb connection error",error)
//         process.exit(1);
//     }
// }
// export default connectDB;

import mongoose from "mongoose";

const connectDB = async () => {
    try {
        await mongoose.connect(process.env.MONGO_URI);

        console.log("MongoDB connected successfully.");
        console.log("Connected database:", mongoose.connection.name);
        console.log("MongoDB host:", mongoose.connection.host);

    } catch (error) {
        console.error("MongoDB connection error:", error);
        process.exit(1);
    }
};

export default connectDB;
