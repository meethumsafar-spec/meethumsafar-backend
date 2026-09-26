import mongoose from "mongoose";

// ============================================
// Profile Prompt Schema
// ============================================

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

// ============================================
// Profile Schema
// ============================================

const profileSchema = new mongoose.Schema(
  {
    // ==========================================
    // User Reference
    // ==========================================

    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      unique: true,
      index: true,
    },

    // ==========================================
    // Profile Images
    // S3 Object Keys
    // ==========================================

    images: {
      type: [String],
      default: [],
    },

    // ==========================================
    // Basic Information
    // ==========================================

    fullName: {
      type: String,
      required: true,
      trim: true,
      maxlength: 100,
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
      enum: [
        "male",
        "female",
        "non-binary",
        "other",
        "prefer-not-to-say",
      ],
      default: null,
    },

    height: {
      type: String,
      trim: true,
      default: null,
    },

    // ==========================================
    // Geo Location
    // ==========================================
    // GeoJSON Point
    //
    // coordinates:
    // [longitude, latitude]
    //
    // Example:
    // {
    //   type: "Point",
    //   coordinates: [77.1025, 28.7041]
    // }
    // ==========================================

    location: {
      type: {
        type: String,
        enum: ["Point"],
        required: false,
      },

      coordinates: {
        type: [Number],
        required: false,
        validate: {
          validator: function (coordinates) {
            if (!coordinates || coordinates.length === 0) {
              return true;
            }

            if (coordinates.length !== 2) {
              return false;
            }

            const [longitude, latitude] = coordinates;

            return (
              longitude >= -180 &&
              longitude <= 180 &&
              latitude >= -90 &&
              latitude <= 90
            );
          },
          message:
            "Location coordinates must be [longitude, latitude] with valid values.",
        },
      },
    },

    // ==========================================
    // Profession
    // ==========================================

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

    // ==========================================
    // Interests
    // ==========================================

    interests: {
      type: [String],
      default: [],
    },

    // ==========================================
    // Dating Preferences
    // ==========================================

    lookingFor: {
      type: [String],
      default: [],
    },

    whatImReallyInto: {
      type: [String],
      default: [],
    },

    // ==========================================
    // Lifestyle
    // ==========================================

    lifestyle: {
      drinking: {
        type: String,
        default: null,
        trim: true,
      },

      smoking: {
        type: String,
        default: null,
        trim: true,
      },

      workout: {
        type: String,
        default: null,
        trim: true,
      },

      kids: {
        type: String,
        default: null,
        trim: true,
      },

      familyPlans: {
        type: String,
        default: null,
        trim: true,
      },

      maritalStatus: {
        type: String,
        default: null,
        trim: true,
      },
    },

    // ==========================================
    // Profile Prompts
    // ==========================================

    prompts: {
      type: [promptSchema],
      default: [],
    },

    // ==========================================
    // Profile Status
    // ==========================================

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

// ============================================
// Geo Location Index
// ============================================

profileSchema.index({
  location: "2dsphere",
});

// ============================================
// Model
// ============================================

const Profile = mongoose.model("Profile", profileSchema);

export default Profile;