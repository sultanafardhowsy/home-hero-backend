import mongoose from 'mongoose';

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
    },
    email: {
      type: String,
      required: true,
      unique: true,
    },
    password: {
      type: String,
      required: true,
    },
    role: {
      type: String,
      enum: ['customer', 'provider', 'admin'],
      default: 'customer',
    },
    phone: {
      type: String,
    },
    address: {
      type: String,
    },
    // Suspended users cannot log in or use the API.
    suspended: { type: Boolean, default: false },
    // Part of every login token. Raising it signs the user out on every device
    // (password change, "sign out everywhere", suspension).
    tokenVersion: { type: Number, default: 0 },
    passwordChangedAt: { type: Date },
  },
  {
    timestamps: true,
  }
);

const User = mongoose.model('User', userSchema);
export default User;
