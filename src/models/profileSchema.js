import mongoose from "mongoose";

const promptSchema = new mongoose.Schema(
  {
    heading: {
      type: String,
      required: true,
      trim: true,
    },
    description: {
      type: String,
      required: true,
      trim: true,
      maxlength: 180,
    },
  },
  {
    _id: false,
  }
);

// Keep legacy `images` as original S3 key strings. This separate map records
// generated derivative keys so reads and backfills remain backward-compatible.
const imageVariantSchema = new mongoose.Schema(
  {
    originalKey: { type: String, required: true },
    thumbKey: { type: String, required: true },
    cardKey: { type: String, required: true },
  },
  { _id: false },
);

const profileSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      unique: true,
      index: true,
    },

    images: {
      type: [String],
      default: [],
    },

    // Mongoose would otherwise drop variant-key metadata written by the API.
    imageVariants: {
      type: [imageVariantSchema],
      default: [],
    },

    fullName: {
      type: String,
      required: true,
      trim: true,
      maxlength: 100,
    },

    about: {
      type: String,
      trim: true,
      default: null,
    },

    email: {
      type: String,
      trim: true,
      lowercase: true,
      default: null,
    },

    dob: {
      type: Date,
      default: null,
    },

    gender: {
      type: String,
      enum: ["male", "female", "non-binary", "other", "prefer-not-to-say"],
      default: null,
    },

    height: {
      type: String,
      trim: true,
      default: null,
    },

    location: {
      type: {
        type: String,
        enum: ["Point"],
        default: "Point",
      },
      coordinates: {
        type: [Number],
        default: [77.1025, 28.7041],
        validate: {
          validator: (coordinates) => {
            if (!coordinates) return true;
            if (coordinates.length !== 2) return false;

            const [longitude, latitude] = coordinates;

            return (
              Number.isFinite(longitude) &&
              Number.isFinite(latitude) &&
              longitude >= -180 &&
              longitude <= 180 &&
              latitude >= -90 &&
              latitude <= 90
            );
          },
          message: "Location coordinates must be [longitude, latitude] with valid values.",
        },
      },
    },

    // Cached reverse-geocoded label; profile reads must not call an external service.
    locationName: {
      type: String,
      trim: true,
      maxlength: 160,
      default: null,
    },

    profession: {
      type: String,
      trim: true,
      default: null,
    },

    professionDetails: {
      type: String,
      trim: true,
      default: null,
    },

    interests: {
      type: [String],
      default: [],
    },

    lookingFor: {
      type: [String],
      default: [],
    },

    whatImReallyInto: {
      type: [String],
      default: [],
    },

    lifestyle: {
      drinking: {
        type: String,
        trim: true,
        default: null,
      },
      smoking: {
        type: String,
        trim: true,
        default: null,
      },
      workout: {
        type: String,
        trim: true,
        default: null,
      },
      kids: {
        type: String,
        trim: true,
        default: null,
      },
      familyPlans: {
        type: String,
        trim: true,
        default: null,
      },
      maritalStatus: {
        type: String,
        trim: true,
        default: null,
      },
    },

    prompts: {
      type: [promptSchema],
      default: [],
    },

    referralCode: {
      type: String,
      trim: true,
      default: null,
    },

    joiningCode: {
      type: String,
      trim: true,
      default: null,
    },

    profileVerified: {
      type: Boolean,
      default: false,
    },

    status: {
      type: String,
      enum: ["active", "draft", "deleted"],
      default: "draft",
    },
  },
  {
    timestamps: true,
  }
);

profileSchema.index({ location: "2dsphere" });

const Profile = mongoose.model("Profile", profileSchema);

export default Profile;
