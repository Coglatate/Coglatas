const millisecondsPerDay = 86_400_000;

export interface GanttDateWindow {
  readonly start: string;
  readonly end: string;
}

export interface CivilDate {
  readonly date: Date;
  readonly ordinal: number;
}

export function civilDate(value: string | null): CivilDate | null {
  const parts = value?.match(/^(\d{4})-(\d{2})-(\d{2})$/u);
  if (!parts) {return null;}
  const year = Number(parts[1]);
  const month = Number(parts[2]) - 1;
  const day = Number(parts[3]);
  const date = new Date(0);
  date.setFullYear(year, month, day);
  date.setHours(0, 0, 0, 0);
  if (year < 1 || date.getFullYear() !== year || date.getMonth() !== month || date.getDate() !== day) {return null;}

  const utc = new Date(0);
  utc.setUTCFullYear(year, month, day);
  return { date, ordinal: utc.getTime() / millisecondsPerDay };
}

export function civilDayAt(ordinal: number): string | null {
  const date = new Date(ordinal * millisecondsPerDay);
  return Number.isInteger(ordinal) && Number.isFinite(date.getTime()) && date.getUTCFullYear() >= 1
    && date.getUTCFullYear() <= 9999 ? date.toISOString().slice(0, 10) : null;
}