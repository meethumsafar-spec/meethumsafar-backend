import mongoose from "mongoose";
import env from "./env.js";

let connectionPromise;

const connectDB = async () => {
  if (mongoose.connection.readyState === 1) return mongoose;
  if (mongoose.connection.readyState === 2 && connectionPromise) return connectionPromise;
  // A warm serverless instance may have lost its idle connection after an earlier success.
  if (mongoose.connection.readyState !== 2) connectionPromise = undefined;
  if (connectionPromise) return connectionPromise;

  connectionPromise = mongoose.connect(env.MONGODB_URI)
    .then((connection) => {
      console.log("=================================");
      console.log("MongoDB Connected");
      console.log(`Host     : ${connection.connection.host}`);
      console.log(`Database : ${connection.connection.name}`);
      console.log("=================================");
      return connection;
    })
    .catch((error) => {
      connectionPromise = undefined;
      throw error;
    });

  return connectionPromise;
};

export default connectDB;
