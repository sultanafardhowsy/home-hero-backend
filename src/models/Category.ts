import mongoose from 'mongoose';

// A type of work customers can browse (e.g. Plumbing). Providers publish their
// own services (Listings) inside a category.
const categorySchema = new mongoose.Schema(
  {
    // Stable identifier, also used by the frontend for translations (e.g. "Plumbing", "HVAC").
    key: { type: String, required: true, unique: true, trim: true },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    nameBn: { type: String, trim: true, maxlength: 80 },
    description: { type: String, maxlength: 500 },
    descriptionBn: { type: String, maxlength: 500 },
    icon: { type: String, maxlength: 16 }, // emoji
    isActive: { type: Boolean, default: true },
    sortOrder: { type: Number, default: 0 },
  },
  { timestamps: true }
);

categorySchema.index({ isActive: 1, sortOrder: 1 });

const Category = mongoose.model('Category', categorySchema);
export default Category;
