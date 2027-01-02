import { verifyToken } from "../utils/jwt.js";
import User from "../models/User.js";
import BlockedToken from "../models/BlockedToken.js";

const SocketAuth = async (socket, next) => {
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

        const [user, revoked] = await Promise.all([
            User.findById(decoded.id).select("status authVersion isPhoneVerified").lean(),
            decoded.tokenId ? BlockedToken.exists({ jti: decoded.tokenId }) : null,
        ]);
        if (
            !user ||
            user.status !== "active" ||
            !user.isPhoneVerified ||
            (decoded.authVersion || 0) !== (user.authVersion || 0) ||
            revoked
        ) {
            return next(new Error("Authentication error: Account or session is inactive"));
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
