export function aqPresentationSchedule(titleInput: string, venueInput: string, startInput: string, endInput: string) {
  const title = titleInput.trim();
  const venue = venueInput.trim();
  const start = new Date(startInput);
  const end = new Date(endInput);
  if (!title || title.length > 200 || venue.length > 300 || !(start < end)) return null;

  return { title, startAt: start.toISOString(), endAt: end.toISOString(), ...(venue ? { venue } : {}) };
}
