import multer from "multer";

const storage = multer.memoryStorage();
let inFlightUploads = 0;
const MAX_CONCURRENT_UPLOADS = 2;

// Put a hard process-level ceiling on buffered multipart requests. The response
// listeners release the slot for success, parser errors, and client disconnects.
export const uploadConcurrencyGuard = (req, res, next) => {
    if (inFlightUploads >= MAX_CONCURRENT_UPLOADS) {
        return res.status(503).json({ success: false, message: "Upload capacity is busy. Please retry shortly." });
    }

    inFlightUploads += 1;
    let released = false;
    const release = () => {
        if (released) return;
        released = true;
        inFlightUploads = Math.max(0, inFlightUploads - 1);
    };
    res.once("finish", release);
    res.once("close", release);
    return next();
};

const fileFilter = (req, file, cb) => {
    if (file.mimetype.startsWith("image/")) {
        cb(null, true);
    } else {
        cb(new Error("Only image files are allowed"), false);
    }
};

const audioFilter = (req, file, cb) => {
    if (file.mimetype.startsWith("audio/")) {
        cb(null, true);
    } else {
        cb(new Error("Only audio files are allowed"), false);
    }
};

const upload = multer({
    storage,
    fileFilter,
    limits: {
        fileSize: 5 * 1024 * 1024,
        files: 6,
        fields: 10,
        parts: 20,
        fieldSize: 64 * 1024,
    },
});

const audioUpload = multer({
    storage,
    fileFilter: audioFilter,
    limits: {
        fileSize: 10 * 1024 * 1024,
        files: 1,
        fields: 10,
        parts: 11,
        fieldSize: 64 * 1024,
    },
});

export const uploadSingle = (fieldName) => upload.single(fieldName);

export const uploadSingleAudio = (fieldName) => audioUpload.single(fieldName);

export const uploadMultiple = (fieldName, maxCount = 6) =>
    upload.array(fieldName, maxCount);

export const uploadMultipleAudio = (fieldName, maxCount = 6) =>
    audioUpload.array(fieldName, maxCount);
