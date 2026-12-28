import http from "http";
import path from "path";
import { pathToFileURL } from "url";
import { Server } from "socket.io";

import app from "./src/app.js";
import connectDB from "./src/config/db.js";
import env from "./src/config/env.js";
import SocketAuth from "./src/sockets/Auth.js";
import { SocketPresenceSync, SocketUserJoin, SocketUserLeave } from "./src/sockets/SocketUser.js";
import { startOutboxWorker } from "./src/workers/outboxWorker.js";

const startServer = async () => {
  try {
    // Connect MongoDB
    await connectDB();

    // Create HTTP server
    const server = http.createServer(app);

    // Initialize Socket.IO
    const io = new Server(server, {
      cors: {
        origin: env.CLIENT_URL,
        methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
        credentials: true,
      },
    });


    // Attach `io` to Express so controllers can access it via `req.app.get("io")`
    app.set("io", io);
    // Drain durable socket/SMS tasks from the database after startup.
    startOutboxWorker(() => io);

    io.use(SocketAuth);

    // Socket connection
    io.on("connection", async (socket) => {
      console.log(`Socket connected: ${socket.id}`);

      await SocketUserJoin(socket);

      socket.on("syncPresence", () => SocketPresenceSync(socket));

      socket.on("disconnect", async () => {
        console.log(`Socket disconnected: ${socket.id}`);
        await SocketUserLeave(socket);
      });
    });

    // Start server
    server.listen(env.PORT, () => {
      console.log("=================================");
      console.log("LoveDating Backend Started");
      console.log(`Environment : ${env.NODE_ENV}`);
      console.log(`Port        : ${env.PORT}`);
      console.log(`API         : http://localhost:${env.PORT}`);
      console.log("Socket.IO   : Enabled");
      console.log("=================================");
    });
  } catch (error) {
    console.error("Server startup failed:", error);
    process.exit(1);
  }
};

// Vercel imports this module as a request handler. The persistent local server
// startup below does not run in serverless functions, so connect MongoDB for
// each cold start and reuse the cached connection on warm invocations.
const vercelHandler = async (req, res) => {
  if (req.url === "/health" || req.method === "OPTIONS") return app(req, res);
  try {
    await connectDB();
    return app(req, res);
  } catch (error) {
    console.error("Vercel request database setup failed:", error?.message);
    return res.status(503).json({
      status: false,
      message: "Database unavailable",
      data: null,
    });
  }
};

export default vercelHandler;

const launchedDirectly = process.argv[1]
  && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (launchedDirectly) startServer();
