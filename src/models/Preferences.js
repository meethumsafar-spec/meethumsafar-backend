import mongoose from 'mongoose';

const preferencesSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    unique: true,
    index: true,
  },
  profileId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Profile',
    required: true,
    unique: true,
    index: true,
  },
  showMeOnDiscovery: {
    type: Boolean,
    default: true,
  },
  maxDistanceMin: {
    type: Number,
    default: 5,
    min: 0,
    max: 100,
  },
  maxDistanceMax: {
    type: Number,
    default: 50,
    min: 0,
    max: 100,
  },
  preferredAgeMin: {
    type: Number,
    default: 18,
    min: 18,
    max: 60,
  },
  preferredAgeMax: {
    type: Number,
    default: 60,
    min: 18,
    max: 60,
  },
  newMatchesNotification: {
    type: Boolean,
    default: true,
  },
  messageNotification: {
    type: Boolean,
    default: true,
  },
  incognitoMode: {
    type: Boolean,
    default: false,
  },
  onlineStatus: {
    type: Boolean,
    default: true,
  },
  smartPhotoMode: {
    type: Boolean,
    default: true,
  },
  hideMyAge: {
    type: Boolean,
    default: false,
  },
  hideMyDistance: {
    type: Boolean,
    default: false,
  },
}, {
  timestamps: true,
});

preferencesSchema.pre('validate', function() {
  if (this.maxDistanceMin >= this.maxDistanceMax) {
    throw new Error('Minimum distance must be less than maximum distance');
  }

  if (this.preferredAgeMin > this.preferredAgeMax) {
    throw new Error('Minimum preferred age cannot be greater than maximum preferred age');
  }
});

const Preferences = mongoose.model('Preferences', preferencesSchema);

export default Preferences;