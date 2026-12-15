import dotenv from 'dotenv';
import mongoose from 'mongoose';
import Trainer from '../models/Trainer.js';
import Schedule from '../models/Schedule.js';
import { normalizeAttendanceDate } from '../utils/attendanceDates.js';
import { getOwnedScheduleCodes } from '../utils/trainerSlotCounts.js';
import { filterSchedulesActiveOnDate } from '../utils/activeSchedulesForDate.js';
import { resignationMonthKeyFromDate } from '../utils/trainerEmployment.js';

dotenv.config();

// Source: HR Internal Transfer emails received in December 2026. LWD is the
// calendar day before the transfer effective date, as requested.
const transfers = [
  { employeeId: '135621', name: 'Naga Sai Kamesh T', effectiveDate: '2026-12-24' },
  { employeeId: '136047', name: 'Akuthota Praharsha', effectiveDate: '2026-12-24' },
  { employeeId: '135517', name: 'Thanneru Laxmi Priya', effectiveDate: '2026-12-24' },
  { employeeId: '135938', name: 'Padarthi Bhargavi', effectiveDate: '2026-12-21' },
  { employeeId: '135890', name: 'Mangalagiri Jahnavi', effectiveDate: '2026-12-21' },
  { employeeId: '136580', name: 'Mahendra Urumu', effectiveDate: '2026-12-14' },
  { employeeId: '135402', name: 'Barath M', effectiveDate: '2026-12-15' },
  { employeeId: '136384', name: 'Harinisree K', effectiveDate: '2026-12-15' },
  { employeeId: '136581', name: 'Aswini M', effectiveDate: '2026-12-14' },
  { employeeId: '136625', name: 'Sumit Kumar Gupta', effectiveDate: '2026-12-14' },
  { employeeId: '135887', name: 'Suraydeo Kumar Rana', effectiveDate: '2026-12-14' },
];

const apply = process.argv.includes('--apply');
const dateBefore = (date) => {
  const result = new Date(`${date}T00:00:00.000Z`);
  result.setUTCDate(result.getUTCDate() - 1);
  return result;
};

try {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is not configured');
  await mongoose.connect(process.env.MONGODB_URI, {
    autoCreate: false, autoIndex: false, maxPoolSize: 3, serverSelectionTimeoutMS: 10_000,
  });

  const plan = [];
  const missing = [];
  const alreadyTransferred = [];
  const activeClasses = [];
  for (const item of transfers) {
    const trainer = await Trainer.findOne({ employeeId: item.employeeId }).lean();
    if (!trainer) {
      missing.push(item);
      continue;
    }
    if (['resigned', 'relocated'].includes(trainer.employmentStatus)) {
      alreadyTransferred.push({ employeeId: item.employeeId, name: trainer.name, employmentStatus: trainer.employmentStatus, lwd: trainer.resignationDate });
      continue;
    }

    const effectiveDate = normalizeAttendanceDate(item.effectiveDate);
    const lwd = dateBefore(item.effectiveDate);
    const codes = getOwnedScheduleCodes(trainer);
    const schedules = codes.length
      ? await Schedule.find({ trainerCode: { $in: codes }, $or: [{ ownershipStartDate: null }, { ownershipStartDate: { $lte: lwd } }] })
        .select('subject subjectCode isSpecial specialStartDate specialEndDate trainerCode')
        .lean()
      : [];
    const liveSchedules = await filterSchedulesActiveOnDate(schedules, lwd);
    if (liveSchedules.length) activeClasses.push({ employeeId: item.employeeId, name: trainer.name, activeScheduleCountOnLwd: liveSchedules.length });

    plan.push({
      employeeId: item.employeeId,
      name: trainer.name,
      effectiveDate,
      lwd,
      status: trainer.status,
      employmentStatus: trainer.employmentStatus,
      activeScheduleCountOnLwd: liveSchedules.length,
      changes: {
        employmentStatus: 'relocated',
        resignationDate: lwd,
        includeInAttendanceUntilMonth: resignationMonthKeyFromDate(lwd),
        status: 'archived',
        showInRoster: false,
        successorTrainer: null,
        roleTransferEffectiveDate: effectiveDate,
      },
      before: {
        _id: trainer._id,
        employmentStatus: trainer.employmentStatus,
        resignationDate: trainer.resignationDate,
        includeInAttendanceUntilMonth: trainer.includeInAttendanceUntilMonth,
        status: trainer.status,
        showInRoster: trainer.showInRoster,
        successorTrainer: trainer.successorTrainer,
        roleTransferEffectiveDate: trainer.roleTransferEffectiveDate,
      },
    });
  }

  console.log(JSON.stringify({
    database: mongoose.connection.name,
    mode: apply ? 'apply' : 'dry-run',
    matched: plan.length,
    missing,
    alreadyTransferred,
    activeClasses,
    plan: plan.map(({ employeeId, name, effectiveDate, lwd, activeScheduleCountOnLwd, changes }) => ({
      employeeId, name, effectiveDate, lwd, activeScheduleCountOnLwd, changes,
    })),
  }, null, 2));

  if (apply && (missing.length || alreadyTransferred.length || activeClasses.length || plan.length !== transfers.length)) {
    throw new Error('Preflight did not pass for every record; no database changes were applied.');
  }

  if (apply) {
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        for (const row of plan) {
          const filter = {
            _id: row.before._id,
            employeeId: row.employeeId,
            employmentStatus: row.before.employmentStatus,
            status: row.before.status,
            resignationDate: row.before.resignationDate,
          };
          const result = await Trainer.updateOne(filter, { $set: row.changes }, { session });
          if (result.matchedCount !== 1) throw new Error(`Concurrent trainer record change for ${row.employeeId}; transaction cancelled.`);
        }
      });
    } finally {
      await session.endSession();
    }
    console.log(JSON.stringify({ applied: plan.length }));
  }
} catch (error) {
  console.error(`Transfer update failed (${error.code || error.name}). ${error.name === 'MongoServerSelectionError' ? 'Database connection unavailable.' : error.message}`);
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
