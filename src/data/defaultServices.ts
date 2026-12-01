// Default categories (types of work). `key` matches the old provider "skills" values,
// so the data migration can turn existing skills into listings.
export const DEFAULT_CATEGORIES = [
  { key: 'Plumbing', name: 'Plumbing', nameBn: 'প্লাম্বিং', icon: '🚰', description: 'Leaks, clogged drains, pipe and tap repairs, water heater installs.', descriptionBn: 'লিক, ড্রেন বন্ধ, পাইপ ও কলের মেরামত, ওয়াটার হিটার লাগানো।' },
  { key: 'Electrical', name: 'Electrical', nameBn: 'ইলেকট্রিক্যাল', icon: '💡', description: 'Wiring, sockets, lighting, fuse boxes and safety checks.', descriptionBn: 'ওয়্যারিং, সকেট, লাইট, ফিউজ বক্স ও নিরাপত্তা পরীক্ষা।' },
  { key: 'Cleaning', name: 'Cleaning', nameBn: 'পরিষ্কার-পরিচ্ছন্নতা', icon: '🧹', description: 'Regular, deep and move-in / move-out home cleaning.', descriptionBn: 'নিয়মিত, গভীর এবং বাসা বদলের সময় বাড়ি পরিষ্কার।' },
  { key: 'Painting', name: 'Painting', nameBn: 'রং করা', icon: '🎨', description: 'Interior and exterior painting, touch-ups and wall prep.', descriptionBn: 'ভেতর ও বাইরের দেয়াল রং, টাচ-আপ ও দেয়াল প্রস্তুতি।' },
  { key: 'Gardening', name: 'Gardening', nameBn: 'বাগান পরিচর্যা', icon: '🌿', description: 'Lawn mowing, hedge trimming, planting and garden clean-ups.', descriptionBn: 'ঘাস কাটা, ঝোপ ছাঁটা, গাছ লাগানো ও বাগান পরিষ্কার।' },
  { key: 'Assembly', name: 'Furniture Assembly', nameBn: 'আসবাব সংযোজন', icon: '🪑', description: 'Flat-pack furniture, shelves, TV mounting and fixtures.', descriptionBn: 'ফ্ল্যাট-প্যাক আসবাব, তাক, টিভি মাউন্ট ও ফিটিংস।' },
  { key: 'Roofing', name: 'Roofing', nameBn: 'ছাদের কাজ', icon: '🏠', description: 'Roof inspections, leak repairs, gutters and tiles.', descriptionBn: 'ছাদ পরিদর্শন, লিক মেরামত, নালা ও টাইলস।' },
  { key: 'HVAC', name: 'AC & Heating', nameBn: 'এসি ও হিটিং', icon: '❄️', description: 'AC servicing, heating repairs, ventilation and filters.', descriptionBn: 'এসি সার্ভিসিং, হিটিং মেরামত, ভেন্টিলেশন ও ফিল্টার।' },
  { key: 'Carpentry', name: 'Carpentry', nameBn: 'কাঠের কাজ', icon: '🪚', description: 'Doors, cabinets, custom woodwork and repairs.', descriptionBn: 'দরজা, কেবিনেট, কাস্টম কাঠের কাজ ও মেরামত।' },
  { key: 'Pest Control', name: 'Pest Control', nameBn: 'পোকামাকড় দমন', icon: '🐜', description: 'Treatment for insects, rodents and preventive inspections.', descriptionBn: 'পোকা ও ইঁদুর দমন এবং প্রতিরোধমূলক পরিদর্শন।' },
].map((c, i) => ({ ...c, sortOrder: i }));

// Default plans. Limits/prices can be changed later in the database (admin tools in Phase D).
// Stripe Price ids come from the environment the first time a plan is created.
export const DEFAULT_PLANS = [
  { key: 'free', name: 'Free', nameBn: 'ফ্রি', priceMonthly: 0, serviceLimit: 1, sortOrder: 0 },
  { key: 'pro', name: 'Pro', nameBn: 'প্রো', priceMonthly: 9.99, serviceLimit: 5, sortOrder: 1, priceEnv: 'STRIPE_PRO_PRICE_ID' },
  { key: 'business', name: 'Business', nameBn: 'বিজনেস', priceMonthly: 24.99, serviceLimit: null, sortOrder: 2, priceEnv: 'STRIPE_BUSINESS_PRICE_ID' },
];
