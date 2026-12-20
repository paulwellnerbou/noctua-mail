import { describe, expect, it } from "bun:test";
import {
  buildTimeGroupKey,
  buildWeekGroupKey,
  buildInviteDeckGroupKeyFromEvent,
  buildInviteDeckGroupKeyFromBounds,
  DATE_GROUP_ORDER,
  getLocalDayStarts,
  INVITE_DECK_GROUP_BY,
  INVITE_DECK_GROUP_ORDER,
  parseDayStarts,
  serializeDayStarts,
  sortGroupsForGroupBy
} from "./messageGrouping";

function localDateMs(year: number, monthIndex: number, day: number, hour = 0) {
  return new Date(year, monthIndex, day, hour).getTime();
}

describe("buildTimeGroupKey", () => {
  const dayStarts = getLocalDayStarts(localDateMs(2026, 1, 28, 12));

  it("keeps invite deck grouped into UPCOMING and PAST", () => {
    expect(buildTimeGroupKey(localDateMs(2026, 1, 28, 9), INVITE_DECK_GROUP_BY, dayStarts)).toBe(
      "UPCOMING"
    );
    expect(buildTimeGroupKey(localDateMs(2026, 2, 2, 9), INVITE_DECK_GROUP_BY, dayStarts)).toBe(
      "UPCOMING"
    );
    expect(buildTimeGroupKey(localDateMs(2026, 1, 27, 23), INVITE_DECK_GROUP_BY, dayStarts)).toBe(
      "PAST"
    );
  });

  it("keeps standard date grouping unchanged", () => {
    expect(buildTimeGroupKey(localDateMs(2026, 1, 28, 9), "date", dayStarts)).toBe("Today");
    expect(buildTimeGroupKey(localDateMs(2026, 1, 27, 12), "date", dayStarts)).toBe("Yesterday");
    expect(buildTimeGroupKey(localDateMs(2026, 1, 24, 12), "date", dayStarts)).toBe("This Week");
    expect(buildTimeGroupKey(localDateMs(2026, 1, 10, 12), "date", dayStarts)).toBe("Older");
  });
});

describe("getLocalDayStarts", () => {
  // In a process of its own: a time zone set here would leak into other tests.
  function dayStartsInBerlin(now: string) {
    const { stdout } = Bun.spawnSync({
      cmd: [
        process.execPath,
        "-e",
        `import { getLocalDayStarts } from "./messageGrouping";
         console.log(JSON.stringify(getLocalDayStarts(Date.parse("${now}"))));`
      ],
      cwd: import.meta.dir,
      env: { ...process.env, TZ: "Europe/Berlin" }
    });
    return JSON.parse(stdout.toString());
  }

  it("returns midnights on both sides of a clock change", () => {
    // Clocks go forward on 29 March 2026 and back on 25 October 2026.
    expect(dayStartsInBerlin("2026-03-30T12:00:00+02:00")).toEqual({
      today: Date.parse("2026-03-30T00:00:00+02:00"),
      yesterday: Date.parse("2026-03-29T00:00:00+01:00"),
      weekAgo: Date.parse("2026-03-23T00:00:00+01:00")
    });
    expect(dayStartsInBerlin("2026-10-26T12:00:00+01:00")).toEqual({
      today: Date.parse("2026-10-26T00:00:00+01:00"),
      yesterday: Date.parse("2026-10-25T00:00:00+02:00"),
      weekAgo: Date.parse("2026-10-19T00:00:00+02:00")
    });
  });
});

describe("parseDayStarts", () => {
  it("reads what serializeDayStarts wrote and ignores anything else", () => {
    const dayStarts = getLocalDayStarts(localDateMs(2026, 1, 28, 12));
    expect(parseDayStarts(serializeDayStarts(dayStarts))).toEqual(dayStarts);
    for (const value of [null, undefined, "", "3", "3,2", "3,2,1,0", "1,2,3", "3,2,0", "3,2,x", 321]) {
      expect(parseDayStarts(value)).toBeUndefined();
    }
  });
});

describe("buildWeekGroupKey", () => {
  it("matches SQLite-style local week buckets with Monday-based week numbering", () => {
    expect(buildWeekGroupKey(localDateMs(2026, 0, 1, 12))).toBe("2026-W00");
    expect(buildWeekGroupKey(localDateMs(2026, 0, 5, 12))).toBe("2026-W01");
    expect(buildWeekGroupKey(localDateMs(2025, 11, 31, 12))).toBe("2025-W52");
    expect(buildWeekGroupKey(localDateMs(2024, 5, 17, 12))).toBe("2024-W25");
    expect(buildWeekGroupKey(localDateMs(2024, 5, 23, 12))).toBe("2024-W25");
    expect(buildWeekGroupKey(localDateMs(2024, 5, 24, 12))).toBe("2024-W26");
  });
});

describe("sortGroupsForGroupBy", () => {
  it("sorts invite deck buckets as UPCOMING then PAST", () => {
    const groups = sortGroupsForGroupBy(
      [{ key: "PAST" }, { key: "UPCOMING" }],
      INVITE_DECK_GROUP_BY
    );
    expect(groups.map((group) => group.key)).toEqual([...INVITE_DECK_GROUP_ORDER]);
  });

  it("sorts standard date buckets with the existing order", () => {
    const groups = sortGroupsForGroupBy(
      [{ key: "Older" }, { key: "Today" }, { key: "This Week" }, { key: "Yesterday" }],
      "date"
    );
    expect(groups.map((group) => group.key)).toEqual([...DATE_GROUP_ORDER]);
  });
});

describe("buildInviteDeckGroupKeyFromEvent", () => {
  const nowMs = localDateMs(2026, 1, 28, 12);

  it("treats recurring events with future instances as UPCOMING", () => {
    expect(
      buildInviteDeckGroupKeyFromEvent(
        {
          eventStartAtMs: localDateMs(2026, 1, 1, 9),
          eventEndAtMs: localDateMs(2026, 1, 1, 10),
          recurrenceRule: "FREQ=WEEKLY"
        },
        nowMs
      )
    ).toBe("UPCOMING");
  });

  it("treats in-progress events as UPCOMING", () => {
    expect(
      buildInviteDeckGroupKeyFromEvent(
        {
          eventStartAtMs: localDateMs(2026, 1, 28, 11),
          eventEndAtMs: localDateMs(2026, 1, 28, 13)
        },
        nowMs
      )
    ).toBe("UPCOMING");
  });

  it("treats ended one-off events as PAST", () => {
    expect(
      buildInviteDeckGroupKeyFromEvent(
        {
          eventStartAtMs: localDateMs(2026, 1, 27, 9),
          eventEndAtMs: localDateMs(2026, 1, 27, 10)
        },
        nowMs
      )
    ).toBe("PAST");
  });
});

describe("buildInviteDeckGroupKeyFromBounds", () => {
  const nowMs = localDateMs(2026, 1, 28, 12);

  it("treats bounded events ending in the past as PAST", () => {
    expect(
      buildInviteDeckGroupKeyFromBounds(
        {
          eventFirstStartAtMs: localDateMs(2026, 1, 27, 9),
          eventLastEndAtMs: localDateMs(2026, 1, 27, 10)
        },
        nowMs
      )
    ).toBe("PAST");
  });

  it("treats unbounded events as UPCOMING", () => {
    expect(
      buildInviteDeckGroupKeyFromBounds(
        {
          eventFirstStartAtMs: localDateMs(2026, 1, 1, 9),
          eventLastEndAtMs: null
        },
        nowMs
      )
    ).toBe("UPCOMING");
  });
});
