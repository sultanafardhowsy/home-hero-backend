// Runs once per server start (on the first database connection):
// seeds default categories and plans, then applies one-time data migrations.
// Every step is safe to run again.
import mongoose from 'mongoose';
import Category from '../models/Category';
import SubscriptionPlan from '../models/SubscriptionPlan';
import Listing from '../models/Listing';
import Provider from '../models/Provider';
import Booking from '../models/Booking';
import Service from '../models/Service';
import Payment from '../models/Payment';
import Review from '../models/Review';
import User from '../models/User';
import { slotKeyFor, slotStart } from '../services/scheduleService';
import { DEFAULT_CATEGORIES, DEFAULT_PLANS } from './defaultServices';

export const seedCategories = async () => {
  if ((await Category.estimatedDocumentCount()) > 0) return;
  await Category.insertMany(DEFAULT_CATEGORIES);
};

export const seedPlans = async () => {
  for (const { priceEnv, ...plan } of DEFAULT_PLANS) {
    await SubscriptionPlan.updateOne({ key: plan.key }, { $setOnInsert: plan }, { upsert: true });
    // Fill in the Stripe Price id from the environment if the plan doesn't have one yet.
    const priceId = priceEnv ? process.env[priceEnv] : undefined;
    if (priceId) {
      await SubscriptionPlan.updateOne({ key: plan.key, stripePriceId: { $in: [null, ''] } }, { $set: { stripePriceId: priceId } });
    }
  }
};

const MIGRATION_ID = 'phaseA-listings';

/**
 * Before Phase A, providers ticked categories ("skills") and had one hourly rate.
 * This turns every skill into a real listing, keeps hidden (over-limit) skills as
 * paused listings, adds any admin-created catalog entries as categories, and gives
 * old bookings a snapshot. Recorded in the `migrations` collection so it runs once.
 */
export const migrateSkillsToListings = async () => {
  const migrations = mongoose.connection.collection<{ _id: string; at: Date }>('migrations');
  if (await migrations.findOne({ _id: MIGRATION_ID })) return;

  // 1. Legacy catalog entries become categories (keyed by their old category name).
  const legacy = await Service.find().lean();
  for (const s of legacy) {
    await Category.updateOne(
      { key: s.category },
      { $setOnInsert: { key: s.category, name: s.name, description: s.description, icon: s.image, isActive: s.isActive !== false } },
      { upsert: true }
    );
  }
  const categories = await Category.find().lean();
  const byKey = new Map(categories.map((c) => [c.key.toLowerCase(), c]));

  // 2. Skills become listings.
  const providers = await Provider.find({ $or: [{ 'skills.0': { $exists: true } }, { 'inactiveSkills.0': { $exists: true } }] });
  for (const p of providers) {
    if (await Listing.exists({ provider: p._id })) continue;
    const make = (skill: string, active: boolean) => {
      const cat = byKey.get(skill.toLowerCase());
      if (!cat) return null;
      return {
        provider: p._id,
        category: cat._id,
        title: cat.name,
        description: cat.description,
        price: p.pricing ?? 50,
        priceUnit: 'hour',
        serviceArea: p.serviceArea,
        status: active ? 'active' : 'paused',
        ...(active ? { activatedAt: new Date() } : { pausedReason: 'plan_limit' }),
      };
    };
    const docs = [
      ...p.skills.map((s) => make(s, true)),
      ...(p.inactiveSkills || []).map((s) => make(s, false)),
    ].filter(Boolean);
    if (docs.length) await Listing.insertMany(docs);
  }

  // 3. Old bookings get a snapshot so history shows the right title and price.
  const old = await Booking.find({ 'snapshot.title': { $exists: false } }).populate('service');
  for (const b of old) {
    const svc = b.service as unknown as { name?: string; category?: string } | null;
    const cat = svc?.category ? byKey.get(svc.category.toLowerCase()) : undefined;
    await Booking.updateOne(
      { _id: b._id },
      {
        $set: {
          snapshot: { title: svc?.name || 'Home service', categoryKey: svc?.category, categoryName: cat?.name, price: b.price, priceUnit: 'hour' },
          ...(cat ? { category: cat._id } : {}),
        },
      }
    );
  }

  await migrations.insertOne({ _id: MIGRATION_ID, at: new Date() });
  console.log(`Migration ${MIGRATION_ID}: ${providers.length} providers, ${old.length} bookings`);
};

/**
 * Phase B: bookings get a payment status separate from the job status, and open
 * bookings claim their time slot so nobody can be double-booked into it.
 */
export const migrateBookingPayments = async () => {
  const migrations = mongoose.connection.collection<{ _id: string; at: Date }>('migrations');
  const id = 'phaseB-booking-payments';
  if (await migrations.findOne({ _id: id })) return;

  // Pipeline updates (copying one field into another) must be allowed explicitly.
  await Booking.updateMany(
    { paidAt: { $ne: null }, refundedAt: { $ne: null } },
    [{ $set: { paymentStatus: 'refunded', refundAmount: '$price' } }],
    { updatePipeline: true }
  );
  await Booking.updateMany({ paidAt: { $ne: null }, refundedAt: null }, { $set: { paymentStatus: 'paid' } });
  await Booking.updateMany({ paidAt: null }, { $set: { paymentStatus: 'unpaid' } });
  await Payment.updateMany({ status: 'refunded' }, [{ $set: { refundedAmount: '$amount' } }], { updatePipeline: true });

  const open = await Booking.find({
    status: { $in: ['Pending', 'Accepted', 'Paid', 'On the Way', 'In Progress'] },
    slotKey: null,
  }).select('provider date time');
  for (const b of open) {
    if (!/^\d{2}:\d{2}$/.test(b.time || '')) continue;
    const date = new Date(b.date).toISOString().slice(0, 10);
    await Booking.updateOne(
      { _id: b._id },
      { $set: { slotKey: slotKeyFor(b.provider, date, b.time), startsAt: slotStart(date, b.time) } }
    ).catch(() => undefined); // two old bookings in one slot: the first keeps it
  }

  await migrations.insertOne({ _id: id, at: new Date() });
  console.log(`Migration ${id}: ${open.length} open bookings`);
};

/** Phase C: reviews link to the reviewed service so service pages can show them. */
export const migrateReviewListings = async () => {
  const migrations = mongoose.connection.collection<{ _id: string; at: Date }>('migrations');
  const id = 'phaseC-review-listings';
  if (await migrations.findOne({ _id: id })) return;
  const reviews = await Review.find({ listing: null }).select('booking').lean();
  let linked = 0;
  for (const r of reviews) {
    const booking = await Booking.findById(r.booking).select('listing').lean();
    if (booking?.listing) {
      await Review.updateOne({ _id: r._id }, { $set: { listing: booking.listing } });
      linked++;
    }
  }
  await migrations.insertOne({ _id: id, at: new Date() });
  console.log(`Migration ${id}: ${linked} of ${reviews.length} reviews linked`);
};

/** Phase D: everyone who was already a provider stays visible (approved). */
export const migrateProviderApprovals = async () => {
  const migrations = mongoose.connection.collection<{ _id: string; at: Date }>('migrations');
  const id = 'phaseD-provider-approvals';
  if (await migrations.findOne({ _id: id })) return;
  const res = await Provider.updateMany(
    { approvalStatus: { $exists: false } },
    { $set: { approvalStatus: 'approved', reviewedAt: new Date() } }
  );
  await migrations.insertOne({ _id: id, at: new Date() });
  console.log(`Migration ${id}: ${res.modifiedCount} providers approved`);
};

/**
 * Gives admin rights to the existing accounts listed in ADMIN_EMAILS
 * (comma-separated). Admins can't sign up through the app; this is how the first
 * ones are made on a hosted database without handing out its password.
 */
export const promoteBootstrapAdmins = async () => {
  const emails = String(process.env.ADMIN_EMAILS || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  if (!emails.length) return 0;
  const res = await User.updateMany({ email: { $in: emails }, role: { $ne: 'admin' } }, { $set: { role: 'admin' } });
  if (res.modifiedCount) console.log(`Promoted ${res.modifiedCount} account(s) from ADMIN_EMAILS to admin`);
  return res.modifiedCount;
};

export const runSetup = async () => {
  await seedCategories();
  await seedPlans();
  await migrateSkillsToListings();
  await migrateBookingPayments();
  await migrateReviewListings();
  await migrateProviderApprovals();
  await promoteBootstrapAdmins();
};
