import mongoose from 'mongoose';

// Only the filtered attendance export is stored. Credentials and other employees
// from the company-wide HRMS response never enter this collection.
const recordSchema = new mongoose.Schema({
  associate_id: String, name: String, date: String, punch_in: String,
  punch_out: String, duration: String, status: String, comments: String,
}, { _id: false });
const schema = new mongoose.Schema({
  date: { type: String, required: true, unique: true },
  records: { type: [recordSchema], default: [] },
  syncedAt: { type: Date, required: true },
}, { timestamps: true });
export default mongoose.model('AfhAttendanceSnapshot', schema);
