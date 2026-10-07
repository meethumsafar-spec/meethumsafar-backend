import { verifyToken } from "../utils/jwt.js";

const SocketAuth = (socket, next) => {
    try {
        const token = socket.handshake.auth?.token;
        if (!token) {
            return next(new Error("Authentication error: Token not provided"));
        }

        const decoded = verifyToken(token);
        if (!decoded) {
            return next(new Error("Authentication error: Invalid token"));
        }

        // Optional check for token purpose based on your payload
        if (decoded.purpose !== "socket") {
            return next(new Error("Authentication error: Invalid token purpose"));
        }

        if (!decoded.role || decoded.role !== "user") {
            return next(new Error("Authentication error: Invalid user role"));
        }

        // Attach decoded user data to socket object for later use
        socket.user = decoded;

        // CRITICAL: Call next() with no arguments to allow the connection
        return next();
        
    } catch (error) {
        return next(new Error("Authentication error: " + error?.message));
    }
};

export default SocketAuth;