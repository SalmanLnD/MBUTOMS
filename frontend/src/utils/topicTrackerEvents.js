export const TOPIC_TRACKER_UPDATED = 'toms-topic-tracker-updated';
export const notifyTopicTrackerUpdated = () => window.dispatchEvent(new Event(TOPIC_TRACKER_UPDATED));
