export const aiErrorMessage = (failure) => {
  const data = failure.response?.data;
  if (data?.code?.startsWith('AI_') && typeof data.message === 'string') return data.message;
  if (failure.code === 'ECONNABORTED' || failure.response?.status === 504) return 'Sallu took too long to respond. Try one trainer or date at a time. If you were saving, check Topic Tracker before retrying.';
  if (!failure.response) return 'Could not connect to TOMS. Check your connection and try again; the server may be waking up.';
  if (failure.response.status === 429) return 'Sallu is at its request limit. Please wait a minute before retrying.';
  if (failure.response.status === 403) return 'Your account no longer has access to this assistant.';
  if (failure.response.status === 503) return 'Sallu is temporarily busy. Please wait briefly and try again.';
  return 'Sallu could not complete this request. Try a shorter question with one trainer and a date.';
};
