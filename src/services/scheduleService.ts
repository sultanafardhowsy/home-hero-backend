// Time slots and the booking policy (refunds, auto-confirmation).
// All times are in the marketplace's local time (Bangladesh, UTC+6, no daylight
// saving), set by APP_UTC_OFFSET_MINUTES.
import Booking from '../models/Booking';
import { getSetting } from './settingsService';

export const SLOT_MINUTES = 60;
/** A slot must start at least this long from now to be bookable. */
export const MIN_LEAD_MINUTES = 60;

const num = (v: string | undefined, fallback: number) => {
  const n = Number(v);
  return v !== undefined && v !== '' && Number.isFinite(n) ? n : fallback;
};
export const utcOffsetMinutes = () => num(process.env.APP_UTC_OFFSET_MINUTES, 360);
// Admin-editable policy (settingsService; env variables are the fallback).
/** Cancelling at least this many hours before the start gets a full refund. */
export const freeCancelHours = () => getSetting('freeCancelHours');
/** Share refunded when the customer cancels later than that. */
export const lateCancelRefundPercent = () => getSetting('lateCancelRefundPercent');
/** A job the provider marked done is confirmed automatically after this long. */
export const autoConfirmHours = () => getSetting('autoConfirmHours');

export interface WorkingDay {
  day: number; // 0 = Sunday ... 6 = Saturday
  start: string; // "09:00"
  end: string; // "18:00"
}

export const DEFAULT_WORKING_HOURS: WorkingDay[] = [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, start: '09:00', end: '18:00' }));

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const toMinutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const toTime = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** Validates working hours sent by a provider. Returns null if invalid. */
export const parseWorkingHours = (input: unknown): WorkingDay[] | null => {
  // At least one working day; a provider takes a break with the availability switch.
  if (!Array.isArray(input) || input.length === 0 || input.length > 7) return null;
  const seen = new Set<number>();
  const out: WorkingDay[] = [];
  for (const raw of input) {
    const day = Number(raw?.day);
    const start = String(raw?.start ?? '');
    const end = String(raw?.end ?? '');
    if (!Number.isInteger(day) || day < 0 || day > 6 || seen.has(day)) return null;
    if (!TIME_RE.test(start) || !TIME_RE.test(end) || toMinutes(end) - toMinutes(start) < SLOT_MINUTES) return null;
    seen.add(day);
    out.push({ day, start, end });
  }
  return out.sort((a, b) => a.day - b.day);
};

/** "2026-12-05" from a date-only string or an ISO timestamp; null if invalid. */
export const parseDateOnly = (input: unknown): string | null => {
  const s = String(input ?? '').slice(0, 10);
  const m = DATE_RE.exec(s);
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === s ? s : null;
};

/** The moment a slot starts (local date + time → UTC instant). */
export const slotStart = (date: string, time: string) => {
  const [y, mo, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y!, mo! - 1, d!, 0, toMinutes(time)) - utcOffsetMinutes() * 60_000);
};

/** Today's date in local time, e.g. "2026-12-01". */
export const localToday = (now = new Date()) => new Date(now.getTime() + utcOffsetMinutes() * 60_000).toISOString().slice(0, 10);

/** Unique key that stops two active bookings taking the same provider slot. */
export const slotKeyFor = (providerId: unknown, date: string, time: string) => `${String(providerId)}|${date}|${time}`;

export interface Slot {
  time: string;
  available: boolean;
}

/** All of a provider's slots on a date, marking taken and too-soon ones unavailable. */
export const getDaySlots = async (
  provider: { _id: unknown; workingHours?: unknown },
  date: string,
  now = new Date()
): Promise<Slot[]> => {
  const own = (provider.workingHours ?? []) as WorkingDay[];
  const hours = own.length ? own : DEFAULT_WORKING_HOURS;
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  const today = hours.find((h) => h.day === weekday);
  if (!today) return [];

  const times: string[] = [];
  for (let m = toMinutes(today.start); m + SLOT_MINUTES <= toMinutes(today.end); m += SLOT_MINUTES) times.push(toTime(m));

  const taken = new Set(
    (await Booking.find({ slotKey: { $in: times.map((t) => slotKeyFor(provider._id, date, t)) } }).select('time').lean()).map(
      (b) => b.time
    )
  );
  const earliest = now.getTime() + MIN_LEAD_MINUTES * 60_000;
  return times.map((time) => ({ time, available: !taken.has(time) && slotStart(date, time).getTime() >= earliest }));
};

/** When a booking starts. Older bookings without startsAt use their date and time. */
export const bookingStart = (booking: { startsAt?: Date | null; date: Date; time?: string | null }) => {
  if (booking.startsAt) return new Date(booking.startsAt);
  const date = new Date(booking.date).toISOString().slice(0, 10);
  return booking.time && TIME_RE.test(booking.time) ? slotStart(date, booking.time) : new Date(booking.date);
};

export interface RefundQuote {
  refundPercent: number;
  refundAmount: number;
  /** Until when the customer can cancel for a full refund (null if not relevant). */
  freeCancelUntil: Date | null;
}

/**
 * How much a cancellation refunds. Customers get everything back up to
 * FREE_CANCEL_HOURS before the start, then LATE_CANCEL_REFUND_PERCENT. A provider
 * or admin cancelling always refunds in full.
 */
export const refundQuote = (
  booking: { paidAt?: Date | null; price: number; startsAt?: Date | null; date: Date; time?: string | null; refundedAt?: Date | null },
  by: 'customer' | 'provider' | 'admin',
  now = new Date()
): RefundQuote => {
  const freeCancelUntil = new Date(bookingStart(booking).getTime() - freeCancelHours() * 3_600_000);
  if (!booking.paidAt || booking.refundedAt) return { refundPercent: 0, refundAmount: 0, freeCancelUntil: null };
  const refundPercent = by !== 'customer' || now <= freeCancelUntil ? 100 : lateCancelRefundPercent();
  return {
    refundPercent,
    refundAmount: Math.round(booking.price * refundPercent) / 100,
    freeCancelUntil,
  };
};

/**
 * Confirms jobs the customer didn't respond to within AUTO_CONFIRM_HOURS of the
 * provider marking them done. Runs whenever bookings are read (no cron needed).
 */
export const autoConfirmDueJobs = async (now = new Date()) => {
  const cutoff = new Date(now.getTime() - autoConfirmHours() * 3_600_000);
  await Booking.updateMany(
    { status: 'Awaiting Confirmation', workDoneAt: { $lte: cutoff } },
    {
      $set: { status: 'Completed', completedAt: now, autoConfirmed: true },
      $push: { statusHistory: { status: 'Completed', at: now } },
    }
  );
};
