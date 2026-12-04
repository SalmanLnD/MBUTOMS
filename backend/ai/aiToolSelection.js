// Narrow only recognizable requests. Ambiguous questions retain the complete
// permission-filtered tool set; selection never grants access to a hidden tool.
export const selectAiTools = (tools, message) => {
  const text = String(message || '').toLowerCase();
  if (/^\s*(hi|hello|hey|thanks|thank you)[.!\s]*$/.test(text)
    || /^(hello[.!\s]*)?(briefly )?(tell me )?what (can you do|(can you|you can) help (me )?with)[?!.\s]*$/.test(text.trim())) return [];
  const selected = new Set();
  const add = (...names) => names.forEach((name) => selected.add(name));
  if (/\b(timetable|schedule|workload|hours|teaching|classes today)\b/.test(text)) add('get_my_timetable', 'get_trainer_timetable', 'get_trainer_hours');
  if (/\b(available|availability|free|hourly)\b/.test(text)) add('get_trainer_availability');
  if (/\b(venue|where|room|location)\b/.test(text)) add('get_live_venues', 'get_my_timetable', 'get_trainer_timetable');
  if (/\b(attendance|punch|oif|rrd|present|presentees)\b/.test(text)) add('get_my_attendance', 'get_attendance_summary');
  if (/\b(leave|leaves|rrd)\b/.test(text)) add('get_leaves', 'get_attendance_summary');
  if (/\b(replacement|replacements|coverage)\b/.test(text)) add('get_replacements', 'get_trainer_hours');
  if (/\bspecial\b/.test(text)) add('get_special_classes');
  if (/\b(mark|marks|test|tests|student|students)\b/.test(text)) add('get_mark_entry_status', 'get_class_students', 'get_class_student_count');
  if (/\b(observation|observations|demo|demos|plp|rating|ratings)\b/.test(text)) add('get_observations');
  if (/\b(topic|topics|tracker|tracking|covered|syllabus|module|modules)\b/.test(text)) add('get_topic_tracker', 'get_topic_tracker_pending');
  if (/\b(fill|log|record|save|submit|update|enter|taught|covered|completed|slot\s*\d+|s\d+)\b/.test(text)
    && /\b(present|presentees|tracker|topic|topics)\b/.test(text)) add('submit_my_topic_tracker');
  if (!selected.size) return tools;
  const matched = tools.filter((tool) => selected.has(tool.name));
  return matched.length ? matched : tools;
};
