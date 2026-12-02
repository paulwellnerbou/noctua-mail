"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import FullCalendar, { joinClassNames } from "@fullcalendar/react";
import type {
  ButtonInfo,
  CalendarOptions,
  CalendarRef,
  DateClickInfo,
  DatesSetInfo,
  DayCellInfo,
  EventClickInfo,
  EventDisplayInfo,
  EventInput,
  MountInfo
} from "@fullcalendar/react";
import dayGridPlugin from "@fullcalendar/react/daygrid";
import timeGridPlugin from "@fullcalendar/react/timegrid";
import interactionPlugin from "@fullcalendar/react/interaction";
import classicThemePlugin from "@fullcalendar/react/themes/classic";
import rrulePlugin from "@fullcalendar/rrule";
import "@fullcalendar/react/skeleton.css";
import "@fullcalendar/react/themes/classic/theme.css";
import "@fullcalendar/react/themes/classic/palette.css";
import { formatCalendarEventRange } from "@/lib/calendar";
import type { AccountDateFormat, CalendarEvent } from "@/lib/data";
import type { CalendarReminder } from "@/lib/data";
import { useAccountDateFormat } from "@/app/components/AccountDateFormatContext";
import {
  buildAccountCalendarEventsPath,
  buildAccountRemindersPath
} from "@/lib/accountApiPaths";
import {
  expandCalendarEventForRange,
  filterCalendarReminderDuplicates
} from "@/lib/calendarOccurrences";
import { CALENDAR_REMINDERS_UPDATED_EVENT } from "@/app/components/mailclient/utils/calendarReminders";
import { CALENDAR_EVENTS_UPDATED_EVENT } from "./calendarEventsClient";
import {
  NOW_DAY_FRACTION_PROPERTY,
  dayElapsedFraction,
  msUntilNextMinute
} from "./calendarNowIndicator";
import "./fullcalendar-theme.css";

export type CalendarViewHandle = {
  goToDate: (date: Date) => void;
  goToToday: () => void;
};

type Props = {
  accountId: string;
  compact?: boolean;
  firstDay?: 0 | 1;
  onEventClick?: (
    event: CalendarEvent | CalendarReminder,
    kind: "event" | "reminder",
    occurrenceStartAtMs?: number
  ) => void;
  onDateClick?: (date: Date, allDay: boolean) => void;
  /** Opens the new-event dialog (wired to the toolbar "＋ Event" button). */
  onCreateEvent?: () => void;
  calendarRef?: React.RefObject<CalendarRef | null>;
};

function calendarEventToFcEvent(
  ev: CalendarEvent,
  displayStartAtMs = ev.startAtMs,
  displayEndAtMs = ev.endAtMs
): EventInput {
  // FullCalendar's event parser discards `end <= start` and then falls
  // back to `defaultTimedEventDuration` (1h by default), so a true
  // zero-duration "point in time" event (DTSTART == DTEND) gets rendered
  // as a full hour. Pad by 1ms so FC keeps the end; eventMinHeight (10)
  // then clamps the visual to a thin marker, and the hover tooltip
  // reads the real end from extendedProps so the displayed range stays
  // truthful.
  const fcEnd =
    typeof displayEndAtMs === "number"
      ? new Date(displayEndAtMs <= displayStartAtMs ? displayStartAtMs + 1 : displayEndAtMs)
      : undefined;
  return {
    id: ev.recurrenceRule?.trim() ? `${ev.id}-${displayStartAtMs}` : ev.id,
    title: ev.summary,
    start: new Date(displayStartAtMs),
    end: fcEnd,
    allDay: ev.allDay,
    className: joinClassNames(
      `calendar-event-${ev.sourceType}`,
      ev.myPartstat && `calendar-event-partstat-${ev.myPartstat.toLowerCase().replace(/-/g, "")}`
    ),
    extendedProps: { kind: "event", data: ev, displayStartAtMs, displayEndAtMs }
  };
}

function reminderToFcEvent(r: CalendarReminder): EventInput {
  const startMs = r.nextEventStartAtMs ?? r.eventStartAtMs;
  return {
    id: `reminder-${r.id}`,
    title: `🔔 ${r.eventTitle}`,
    start: new Date(startMs),
    end: r.eventEndAtMs ? new Date(startMs + (r.eventEndAtMs - r.eventStartAtMs)) : undefined,
    allDay: false,
    className: "calendar-event-reminder",
    extendedProps: { kind: "reminder", data: r }
  };
}

// FullCalendar only renders hashed theme classes, so every element that
// fullcalendar-theme.css restyles gets a semantic class here. The theme
// plugin's own class options are joined with these, not replaced.
const CALENDAR_CLASS_OPTIONS = {
  viewClass: "calendar-view",
  tableHeaderClass: "calendar-table-header",
  toolbarTitleClass: "calendar-toolbar-title",
  buttonClass: (info: ButtonInfo) =>
    joinClassNames(
      "calendar-button",
      info.isPrimary && "calendar-button-primary",
      info.isSelected && "calendar-button-selected"
    ),
  dayHeaderInnerClass: "calendar-day-header",
  dayCellClass: (info: DayCellInfo) => info.isToday && "calendar-day-today",
  dayCellTopInnerClass: "calendar-day-number",
  slotHeaderInnerClass: "calendar-slot-header",
  eventClass: "calendar-event",
  eventInnerClass: "calendar-event-inner",
  eventTimeClass: "calendar-event-time",
  eventTitleClass: "calendar-event-title",
  columnEventInnerClass: (info: EventDisplayInfo) =>
    joinClassNames("calendar-column-event-inner", info.isShort && "calendar-column-event-inner-short"),
  nowIndicatorLineClass: "calendar-now-line"
} satisfies CalendarOptions;

const CALENDAR_VIEW_KEY = "noctua:calendarView";
// sessionStorage so reopening the app starts at today, while navigating
// away (event detail unmounts FullCalendar) and back restores the spot.
const CALENDAR_DATE_KEY = "noctua:calendarDate";
const ALLOWED_VIEWS = ["dayGridMonth", "timeGridWeek", "timeGridDay"];

function getSavedView(): string {
  try {
    const v = localStorage.getItem(CALENDAR_VIEW_KEY);
    if (v && ALLOWED_VIEWS.includes(v)) return v;
  } catch {}
  return "dayGridMonth";
}

function getSavedDate(): Date | undefined {
  try {
    const v = sessionStorage.getItem(CALENDAR_DATE_KEY);
    if (v) {
      const ms = Date.parse(v);
      if (!Number.isNaN(ms)) return new Date(ms);
    }
  } catch {}
  return undefined;
}

function buildEventHoverTitle(arg: MountInfo<EventDisplayInfo>, dateFormat?: AccountDateFormat) {
  const props = arg.event.extendedProps as {
    kind: "event" | "reminder";
    data: CalendarEvent | CalendarReminder;
    displayEndAtMs?: number;
  };
  const lines = [arg.event.title.trim() || "Calendar event"];

  // Prefer the real end stored in extendedProps over arg.event.end:
  // we synthetically pad zero-duration events by 1ms so FullCalendar
  // doesn't drop the end and render a 1h fallback, but the tooltip
  // should still show the truthful range.
  const realEnd =
    typeof props.displayEndAtMs === "number"
      ? new Date(props.displayEndAtMs)
      : (arg.event.end ?? undefined);

  if (props.kind === "event") {
    const event = props.data as CalendarEvent;
    const rangeLabel = formatCalendarEventRange(arg.event.start ?? undefined, realEnd, {
      allDay: event.allDay,
      startTimeZone: event.startTimezone,
      endTimeZone: event.endTimezone,
      dateFormat
    });
    if (rangeLabel) lines.push(rangeLabel);
    if (event.location?.trim()) lines.push(event.location.trim());
  } else {
    const reminder = props.data as CalendarReminder;
    const rangeLabel = formatCalendarEventRange(arg.event.start ?? undefined, realEnd, {
      startTimeZone: reminder.startTimezone,
      dateFormat
    });
    if (rangeLabel) lines.push(rangeLabel);
    if (reminder.eventLocation?.trim()) lines.push(reminder.eventLocation.trim());
  }

  return lines.join("\n");
}

export default function CalendarView({
  accountId,
  compact = false,
  firstDay = 1,
  onEventClick,
  onDateClick,
  onCreateEvent,
  calendarRef: externalRef
}: Props) {
  const dateFormat = useAccountDateFormat();
  const internalRef = useRef<CalendarRef>(null);
  const calendarRef = externalRef ?? internalRef;
  const [fullCalendarEvents, setFullCalendarEvents] = useState<EventInput[]>([]);
  const fetchRangeRef = useRef<{ startMs: number; endMs: number } | null>(null);
  const fetchRequestIdRef = useRef(0);
  const previousAccountIdRef = useRef<string | null>(null);
  const [initialView] = useState<string>(getSavedView);
  const [initialDate] = useState<Date | undefined>(() =>
    compact ? undefined : getSavedDate()
  );
  const nowFractionRef = useRef<HTMLDivElement>(null);

  const fetchEvents = useCallback(
    async (startMs: number, endMs: number) => {
      if (!accountId) return;
      const requestId = fetchRequestIdRef.current + 1;
      fetchRequestIdRef.current = requestId;
      try {
        const params = new URLSearchParams({
          startMs: String(startMs),
          endMs: String(endMs)
        });
        const [eventsRes, remindersRes] = await Promise.all([
          fetch(buildAccountCalendarEventsPath(accountId, params)),
          fetch(buildAccountRemindersPath(accountId))
        ]);

        const eventsData = eventsRes.ok
          ? ((await eventsRes.json()) as { items?: CalendarEvent[] })
          : { items: [] };
        const remindersData = remindersRes.ok
          ? ((await remindersRes.json()) as { items?: CalendarReminder[] })
          : { items: [] };

        const visibleEvents = (eventsData.items ?? []).flatMap((event) =>
          expandCalendarEventForRange(event, startMs, endMs)
        );
        const visibleReminders = filterCalendarReminderDuplicates(
          remindersData.items ?? [],
          visibleEvents
        );

        const events: EventInput[] = [
          ...visibleEvents.map((occurrence) =>
            calendarEventToFcEvent(
              occurrence.event,
              occurrence.displayStartAtMs,
              occurrence.displayEndAtMs
            )
          ),
          ...visibleReminders.map(reminderToFcEvent)
        ];
        if (fetchRequestIdRef.current !== requestId) {
          return;
        }
        setFullCalendarEvents(events);
      } catch (err) {
        console.error("[CalendarView] fetch error:", err);
      }
    },
    [accountId]
  );

  const handleDatesSet = useCallback(
    (arg: DatesSetInfo) => {
      if (!compact) {
        try {
          localStorage.setItem(CALENDAR_VIEW_KEY, arg.view.type);
          // currentStart is the interval start (1st of month / week start),
          // not arg.start, which can bleed into the previous month's days.
          sessionStorage.setItem(CALENDAR_DATE_KEY, arg.view.currentStart.toISOString());
        } catch {}
      }
      const startMs = arg.start.getTime();
      const endMs = arg.end.getTime();
      const prev = fetchRangeRef.current;
      if (prev && prev.startMs === startMs && prev.endMs === endMs) return;
      fetchRangeRef.current = { startMs, endMs };
      void fetchEvents(startMs, endMs);
    },
    [compact, fetchEvents]
  );

  const handleEventClick = useCallback(
    (arg: EventClickInfo) => {
      const props = arg.event.extendedProps as {
        kind: "event" | "reminder";
        data: CalendarEvent | CalendarReminder;
        displayStartAtMs?: number;
      };
      onEventClick?.(props.data, props.kind, props.displayStartAtMs);
    },
    [onEventClick]
  );

  const handleDateClick = useCallback(
    (arg: DateClickInfo) => {
      onDateClick?.(arg.date, arg.allDay);
    },
    [onDateClick]
  );

  const handleEventDidMount = useCallback(
    (arg: MountInfo<EventDisplayInfo>) => {
      arg.el.title = buildEventHoverTitle(arg, dateFormat);
    },
    [dateFormat]
  );

  // Refetch when accountId changes
  useEffect(() => {
    if (previousAccountIdRef.current === null) {
      previousAccountIdRef.current = accountId;
      return;
    }
    if (previousAccountIdRef.current === accountId) return;
    previousAccountIdRef.current = accountId;
    fetchRangeRef.current = null;
    fetchRequestIdRef.current += 1;
  }, [accountId]);

  // Month view has no time axis, so CSS positions the "now" line from this
  // fraction. Written straight to the DOM: re-rendering FullCalendar every
  // minute would cost a full grid diff and reset the scroll position. Layout
  // effect so the first value lands before paint — the CSS fallback would
  // otherwise flash the mark at the top of today's cell.
  useLayoutEffect(() => {
    const el = nowFractionRef.current;
    if (!el) return;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const now = new Date();
      el.style.setProperty(NOW_DAY_FRACTION_PROPERTY, String(dayElapsedFraction(now)));
      timer = setTimeout(tick, msUntilNextMinute(now));
    };
    tick();
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleCalendarDataUpdated = () => {
      const range =
        fetchRangeRef.current ??
        (() => {
          const view = calendarRef.current?.getApi().view;
          if (!view) return null;
          return {
            startMs: view.activeStart.getTime(),
            endMs: view.activeEnd.getTime()
          };
        })();
      if (!range) return;
      fetchRangeRef.current = range;
      void fetchEvents(range.startMs, range.endMs);
    };
    window.addEventListener(CALENDAR_EVENTS_UPDATED_EVENT, handleCalendarDataUpdated);
    window.addEventListener(CALENDAR_REMINDERS_UPDATED_EVENT, handleCalendarDataUpdated);
    return () => {
      window.removeEventListener(CALENDAR_EVENTS_UPDATED_EVENT, handleCalendarDataUpdated);
      window.removeEventListener(CALENDAR_REMINDERS_UPDATED_EVENT, handleCalendarDataUpdated);
    };
  }, [calendarRef, fetchEvents]);

  if (compact) {
    return (
      <FullCalendar
        ref={calendarRef}
        plugins={[classicThemePlugin, dayGridPlugin, rrulePlugin]}
        className="calendar-root calendar-compact"
        {...CALENDAR_CLASS_OPTIONS}
        initialView="dayGridMonth"
        headerToolbar={false}
        firstDay={firstDay}
        events={fullCalendarEvents}
        eventDidMount={handleEventDidMount}
        datesSet={handleDatesSet}
        eventClick={handleEventClick}
        dateClick={handleDateClick}
        height="auto"
        aspectRatio={1.4}
        fixedWeekCount={false}
      />
    );
  }

  return (
    // `display: contents` keeps FullCalendar the direct layout child of whatever
    // sized it; the wrapper only carries the inherited "now" fraction, and its
    // class gates the month-view rules that read it.
    <div ref={nowFractionRef} className="calendar-now-scope" style={{ display: "contents" }}>
      <FullCalendar
        ref={calendarRef}
        plugins={[classicThemePlugin, dayGridPlugin, timeGridPlugin, interactionPlugin, rrulePlugin]}
        className="calendar-root"
        {...CALENDAR_CLASS_OPTIONS}
        initialView={initialView}
        initialDate={initialDate}
        views={{
          dayGridMonth: {
            className: "calendar-month-view"
          },
          // FullCalendar's default week title drops the day numbers
          // ("Nov – Dec 2026"), which hides which week is shown.
          timeGridWeek: {
            titleFormat: { year: "numeric", month: "short", day: "numeric" }
          },
          // Keep short events readable without making back-to-back entries tall
          // enough to be treated like overlapping conflicts.
          timeGrid: {
            eventMinHeight: 10
          }
        }}
        buttons={
          onCreateEvent
            ? {
                addEvent: {
                  // The leading "＋" reads as a create affordance; `hint`
                  // supplies the title/aria-label.
                  text: "＋ Event",
                  hint: "New event",
                  isPrimary: true,
                  click: () => onCreateEvent()
                }
              }
            : undefined
        }
        headerToolbar={{
          left: onCreateEvent ? "addEvent today" : "today",
          center: "prev title next",
          right: "dayGridMonth,timeGridWeek,timeGridDay"
        }}
        firstDay={firstDay}
        events={fullCalendarEvents}
        eventDidMount={handleEventDidMount}
        nowIndicator
        datesSet={handleDatesSet}
        eventClick={handleEventClick}
        dateClick={handleDateClick}
        height="100%"
        fixedWeekCount={false}
      />
    </div>
  );
}
