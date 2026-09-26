import bcrypt from "bcrypt";

const SALT_ROUNDS = 12;

// Generate a secure password hash
export const hashPassword = async (password) => {
    if (!password || typeof password !== "string") {
        throw new Error("Password is required");
    }

    return bcrypt.hash(password, SALT_ROUNDS);
};

// Validate password against stored hash
export const validatePassword = async (password, hashedPassword) => {
    if (!password || !hashedPassword) {
        return false;
    }

    return bcrypt.compare(password, hashedPassword);
};

// Validate password strength
export const isValidPassword = (password) => {
    if (typeof password !== "string") {
        return false;
    }

    // Minimum 8 characters
    // At least one uppercase, lowercase, number and special character
    return /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z\d]).{8,}$/.test(
        password
    );
};