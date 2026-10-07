import http from "http";
import { Server } from "socket.io";

import app from "./src/app.js";
import connectDB from "./src/config/db.js";
import env from "./src/config/env.js";
import SocketAuth from "./src/sockets/Auth.js";
import { SocketUserJoin, SocketUserLeave } from "./src/sockets/SocketUser.js";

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

    io.use(SocketAuth);

    // Socket connection
    io.on("connection", async (socket) => {
    console.log(`Socket connected: ${socket.id}`);

    await SocketUserJoin(socket);

    // Wait 3 seconds before sending the test notification
    setTimeout(() => {
        const notificationPayload = {
            _id: "64a2f1b3c9e77b001ef84a11",
            recipient: "64a2f0a1c9e77b001ef84a09",
            sender: {
                _id: "64a2f0a1c9e77b001ef84a09",
                fullName: "Sophia Martinez",
                profileVerified: true,
                avatar: "https://images.unsplash.com/photo-1494790108377-be9c29b29330?w=400&auto=format&fit=crop&q=80"
            },
            type: "LIKE",
            title: "New Like!",
            body: "Sophia Martinez liked your profile.",
            isRead: false,
            referenceId: null,
            createdAt: new Date().toISOString(),
            timeAgo: "just now"
        };

        // Emit to the connected socket after the delay
        io.to(socket.user.id).emit("notification", notificationPayload);
        console.log(`Test notification sent to ${socket.user.id}`);
    }, 3000); // 3000 milliseconds = 3 seconds

    socket.on("disconnect", async () => {
        console.log(`Socket disconnected: ${socket.id}`);
        SocketUserLeave(socket);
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

startServer();