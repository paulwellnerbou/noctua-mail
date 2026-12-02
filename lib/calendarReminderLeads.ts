export type CalendarReminderLeadOption = {
  value: string;
  label: string;
  minutes: number;
};

// MCP offers exactly these lead times as well: the reminder dialog can show no other.
export const CALENDAR_REMINDER_LEAD_OPTIONS: CalendarReminderLeadOption[] = [
  { value: "0", label: "0 minutes (at start)", minutes: 0 },
  { value: "5", label: "5 minutes before", minutes: 5 },
  { value: "10", label: "10 minutes before", minutes: 10 },
  { value: "15", label: "15 minutes before", minutes: 15 },
  { value: "20", label: "20 minutes before", minutes: 20 },
  { value: "30", label: "30 minutes before", minutes: 30 },
  { value: "45", label: "45 minutes before", minutes: 45 },
  { value: "60", label: "1 hour before", minutes: 60 },
  { value: "120", label: "2 hours before", minutes: 120 },
  { value: "1440", label: "Day before", minutes: 1440 }
];
