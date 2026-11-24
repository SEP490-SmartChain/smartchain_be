const BUSINESS_OFFSET_MS = 7 * 60 * 60 * 1000;

/** Assign the first cutoff after upload; Monday before 06:00 is already past Sunday's deadline. */
export function settlementSchedule(
  createdAt: Date,
  completedAt: Date | null,
  now: Date,
): {
  dueForWeek: string;
  reconDeadlineAt: string;
  isLate: boolean;
} {
  const local = new Date(createdAt.getTime() + BUSINESS_OFFSET_MS);
  const monday = new Date(
    Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()),
  );
  const daysToCutoff =
    monday.getUTCDay() === 1 && local.getUTCHours() < 6
      ? 0
      : 8 - (monday.getUTCDay() || 7);
  monday.setUTCDate(monday.getUTCDate() + daysToCutoff);
  const deadline = new Date(monday.getTime() - BUSINESS_OFFSET_MS - 1);
  return {
    dueForWeek: monday.toISOString().slice(0, 10),
    reconDeadlineAt: deadline.toISOString(),
    isLate: (completedAt ?? now) > deadline,
  };
}
