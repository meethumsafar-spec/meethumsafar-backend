import multer from "multer";

const storage = multer.memoryStorage();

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
        fileSize: 10 * 1024 * 1024,
    },
});

const audioUpload = multer({
    storage,
    fileFilter: audioFilter,
    limits: {
        fileSize: 50 * 1024 * 1024,
    },
});

export const uploadSingle = (fieldName) => upload.single(fieldName);

export const uploadSingleAudio = (fieldName) => audioUpload.single(fieldName);

export const uploadMultiple = (fieldName, maxCount = 6) =>
    upload.array(fieldName, maxCount);

export const uploadMultipleAudio = (fieldName, maxCount = 6) =>
    audioUpload.array(fieldName, maxCount);