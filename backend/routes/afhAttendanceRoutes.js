import express from 'express';
import { protect, authorizeExact } from '../middleware/auth.js';
import Trainer from '../models/Trainer.js';
import AfhAttendanceSnapshot from '../models/AfhAttendanceSnapshot.js';
import { activeAfhTrainerFilter, buildAfhSnapshot, createAfhSource, currentAfhMonth, filterAfhRecords, saveAfhSnapshot, validateAfhMonth, validateAfhRange } from '../services/afhAttendanceService.js';

const router = express.Router();
const source = createAfhSource();
router.use(protect, authorizeExact('admin', 'manager', 'campus_manager'));
router.use((req, res, next) => req.isDemo
  ? res.status(403).json({ message: 'HRMS attendance is unavailable in demo mode.' }) : next());

// This endpoint never waits for HRMS. The UI refreshes daily fragments separately.
router.get('/snapshot', async (req, res) => {
  try {
    const month = req.query.month || currentAfhMonth();
    validateAfhMonth(month);
    const [trainers, days] = await Promise.all([
      Trainer.find(activeAfhTrainerFilter).select('employeeId name').sort({ name: 1 }).lean(),
      AfhAttendanceSnapshot.find({ date: { $gte: `${month}-01`, $lte: `${month}-31` } }).lean(),
    ]);
    res.json(buildAfhSnapshot(month, trainers, days));
  } catch (error) {
    res.status(error.statusCode || 500).json({ message: error.statusCode ? error.message : 'Could not load saved AFH attendance.' });
  }
});
router.get('/', async (req, res) => {
  try {
    const { start, end } = req.query;
    validateAfhRange(start, end);
    const trainers = await Trainer.find(activeAfhTrainerFilter).select('employeeId name').lean();
    const { payload, syncedAt } = await source(start, end);
    const records = filterAfhRecords(payload, start, end, trainers);
    const writes = [];
    for (let day = new Date(`${start}T00:00:00Z`); day <= new Date(`${end}T00:00:00Z`); day.setUTCDate(day.getUTCDate() + 1)) {
      const date = day.toISOString().slice(0, 10);
      writes.push({
        date, records: records.filter(record => record.date === date), syncedAt: new Date(syncedAt),
      });
    }
    await Promise.all(writes.map(day => saveAfhSnapshot(AfhAttendanceSnapshot, day)));
    res.json({ start, end, records, count: records.length, syncedAt, rosterCount: trainers.length,
      trainers: trainers.map(trainer => ({ employeeId: trainer.employeeId, name: trainer.name })) });
  } catch (error) {
    res.status(error.statusCode || 502).json({ message: error.statusCode ? error.message
      : 'Could not sync attendance from HRMS. Please retry shortly.' });
  }
});
export default router;
