// Seeds the home-service catalog. Run with: npm run seed
// Safe to run more than once: existing services (matched by name) are left alone.
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import Service from './models/Service';

dotenv.config();

// Categories match the provider skill list used by the frontend.
const services = [
  { name: 'Plumbing', category: 'Plumbing', image: '🚰', description: 'Leaks, clogged drains, pipe and tap repairs, water heater installs.' },
  { name: 'Electrical', category: 'Electrical', image: '💡', description: 'Wiring, sockets, lighting, fuse boxes and safety checks.' },
  { name: 'Cleaning', category: 'Cleaning', image: '🧹', description: 'Regular, deep and move-in / move-out home cleaning.' },
  { name: 'Painting', category: 'Painting', image: '🎨', description: 'Interior and exterior painting, touch-ups and wall prep.' },
  { name: 'Gardening', category: 'Gardening', image: '🌿', description: 'Lawn mowing, hedge trimming, planting and garden clean-ups.' },
  { name: 'Furniture Assembly', category: 'Assembly', image: '🪑', description: 'Flat-pack furniture, shelves, TV mounting and fixtures.' },
  { name: 'Roofing', category: 'Roofing', image: '🏠', description: 'Roof inspections, leak repairs, gutters and tiles.' },
  { name: 'AC & Heating', category: 'HVAC', image: '❄️', description: 'AC servicing, heating repairs, ventilation and filters.' },
  { name: 'Carpentry', category: 'Carpentry', image: '🪚', description: 'Doors, cabinets, custom woodwork and repairs.' },
  { name: 'Pest Control', category: 'Pest Control', image: '🐜', description: 'Treatment for insects, rodents and preventive inspections.' },
];

const run = async () => {
  await mongoose.connect(process.env.MONGO_URI as string);
  let added = 0;
  for (const s of services) {
    const result = await Service.updateOne({ name: s.name }, { $setOnInsert: s }, { upsert: true });
    if (result.upsertedCount) added++;
  }
  console.log(`Seed done: ${added} added, ${services.length - added} already existed.`);
  await mongoose.disconnect();
};

run().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
