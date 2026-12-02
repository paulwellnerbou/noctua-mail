"use client";

import { useMemo, useState } from "react";
import { Badge, Button, Callout, Flex, Grid, Select, Text, TextField } from "@radix-ui/themes";
import { CheckCircle, Info, XCircle } from "lucide-react";
import CalendarFeedSection from "@/app/components/account-settings/CalendarFeedSection";
import Field from "@/app/components/account-settings/Field";
import PasswordField from "@/app/components/PasswordField";
import type { Account, CaldavConfig } from "@/lib/data";
import {
  listSupportedCalendarTimeZones,
  resolveDeviceCalendarTimeZone
} from "@/lib/calendarTimezones";

type TestResult = { ok: true; calendars: { displayName?: string; url: string }[] } | { ok: false; message: string };

const SYNC_INTERVAL_OPTIONS = [
  { value: "60000", label: "1 minute" },
  { value: "300000", label: "5 minutes" },
  { value: "900000", label: "15 minutes" },
  { value: "1800000", label: "30 minutes" },
  { value: "3600000", label: "1 hour" }
];

// Radix Select items need a non-empty value; no IANA zone looks like this.
const DEVICE_TIME_ZONE_OPTION = "__device__";

function groupTimeZonesByRegion(zones: string[]) {
  const groups = new Map<string, string[]>();
  zones.forEach((zone) => {
    const slash = zone.indexOf("/");
    const region = slash > 0 ? zone.slice(0, slash) : "Other";
    const bucket = groups.get(region);
    if (bucket) {
      bucket.push(zone);
    } else {
      groups.set(region, [zone]);
    }
  });
  return Array.from(groups.entries());
}

type Props = {
  editingAccount: Account;
  isActive: boolean;
  isExistingAccount: boolean;
  canSave: boolean;
  apiFetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  onUpdateAccount: (next: Account) => void;
  onClose: () => void;
  onSave: () => void;
};

export default function CalendarTabContent({
  editingAccount,
  isActive,
  isExistingAccount,
  canSave,
  apiFetch,
  onUpdateAccount,
  onClose,
  onSave
}: Props) {
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestResult | null>(null);
  const saveDisabled = !isExistingAccount || !canSave;

  const caldav = editingAccount.caldav;

  const updateCaldav = (patch: Partial<CaldavConfig>) => {
    const next: CaldavConfig = {
      url: caldav?.url ?? "",
      user: caldav?.user ?? "",
      password: caldav?.password ?? "",
      ...caldav,
      ...patch
    };
    onUpdateAccount({ ...editingAccount, caldav: next });
  };

  const clearCaldav = () => {
    onUpdateAccount({ ...editingAccount, caldav: undefined });
    setTestResult(null);
  };

  const handleTestConnection = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await fetch("/api/calendar/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: caldav?.url ?? "",
          user: caldav?.user ?? "",
          password: caldav?.password ?? ""
        })
      });
      const data = (await res.json()) as TestResult;
      setTestResult(data);
    } catch {
      setTestResult({ ok: false, message: "Connection failed. Check the URL and credentials." });
    } finally {
      setTesting(false);
    }
  };

  const canTest = Boolean(caldav?.url?.trim() && caldav?.user?.trim() && caldav?.password?.trim());

  const weekStartsOn = editingAccount.settings?.calendar?.weekStartsOn ?? "monday";
  const timeZone = editingAccount.settings?.calendar?.timeZone ?? "";
  const deviceTimeZone = useMemo(() => resolveDeviceCalendarTimeZone(), []);
  const timeZoneGroups = useMemo(() => {
    const zones = listSupportedCalendarTimeZones();
    // A stored zone this browser does not list would otherwise render an empty trigger.
    return groupTimeZonesByRegion(timeZone && !zones.includes(timeZone) ? [timeZone, ...zones] : zones);
  }, [timeZone]);

  const updateTimeZone = (value: string) => {
    const nextCalendar = { ...editingAccount.settings?.calendar };
    if (value === DEVICE_TIME_ZONE_OPTION) {
      delete nextCalendar.timeZone;
    } else {
      nextCalendar.timeZone = value;
    }
    onUpdateAccount({
      ...editingAccount,
      settings: {
        ...editingAccount.settings,
        calendar: nextCalendar
      }
    });
  };

  const updateWeekStartsOn = (value: "monday" | "sunday") => {
    onUpdateAccount({
      ...editingAccount,
      settings: {
        ...editingAccount.settings,
        calendar: {
          ...editingAccount.settings?.calendar,
          weekStartsOn: value
        }
      }
    });
  };

  return (
    <Flex direction="column" gap="4" style={{ height: "100%", minHeight: 0 }}>
      <Flex direction="column" gap="4" style={{ flex: "1 1 auto", minHeight: 0, overflow: "auto" }}>
        <Flex direction="column" gap="3">
          <Text size="3" weight="medium">
            Appearance
          </Text>
          <Field label="Week starts on">
            <Select.Root value={weekStartsOn} onValueChange={(v) => updateWeekStartsOn(v as "monday" | "sunday")}>
              <Select.Trigger style={{ width: "100%" }} />
              <Select.Content position="popper">
                <Select.Item value="monday">Monday</Select.Item>
                <Select.Item value="sunday">Sunday</Select.Item>
              </Select.Content>
            </Select.Root>
          </Field>
          <Field
            label="Time zone"
            hint="Applied to invite times that carry no time zone of their own, such as appointment confirmations. Device time zone means the zone of the device you last opened Noctua on."
          >
            <Select.Root value={timeZone || DEVICE_TIME_ZONE_OPTION} onValueChange={updateTimeZone}>
              <Select.Trigger style={{ width: "100%" }} />
              <Select.Content position="popper">
                <Select.Item value={DEVICE_TIME_ZONE_OPTION}>
                  {deviceTimeZone ? `Device time zone (${deviceTimeZone})` : "Device time zone"}
                </Select.Item>
                {timeZoneGroups.map(([region, zones]) => (
                  <Select.Group key={region}>
                    <Select.Label>{region}</Select.Label>
                    {zones.map((zone) => (
                      <Select.Item key={zone} value={zone}>
                        {zone}
                      </Select.Item>
                    ))}
                  </Select.Group>
                ))}
              </Select.Content>
            </Select.Root>
          </Field>
        </Flex>

        <Flex direction="column" gap="3">
          <Flex align="center" gap="2">
            <Text size="3" weight="medium">
              CalDAV Server
            </Text>
            <Badge size="1" color="gray" variant="soft">
              Optional
            </Badge>
          </Flex>
          <Grid columns="2" gap="3">
            <Field label="Server URL" hint='e.g. "https://caldav.example.com/"'>
              <TextField.Root
                value={caldav?.url ?? ""}
                onChange={(e) => updateCaldav({ url: e.target.value })}
                placeholder="https://caldav.example.com/"
                style={{ width: "100%" }}
              />
            </Field>
            <Field label="Username">
              <TextField.Root
                value={caldav?.user ?? ""}
                onChange={(e) => updateCaldav({ user: e.target.value })}
                placeholder="user@example.com"
                autoComplete="off"
                style={{ width: "100%" }}
              />
            </Field>
            <Field label="Password">
              <PasswordField
                value={caldav?.password ?? ""}
                onChange={(e) => updateCaldav({ password: e.target.value })}
                placeholder="Password"
                autoComplete="new-password"
                style={{ width: "100%" }}
              />
            </Field>
            <Field label="Calendar Path" hint="Leave blank to auto-discover">
              <TextField.Root
                value={caldav?.calendarPath ?? ""}
                onChange={(e) =>
                  updateCaldav({ calendarPath: e.target.value || undefined })
                }
                placeholder="/principals/user/calendar/"
                style={{ width: "100%" }}
              />
            </Field>
            <Field label="Sync Interval">
              <Select.Root
                value={String(caldav?.syncIntervalMs ?? "300000")}
                onValueChange={(v) =>
                  updateCaldav({ syncIntervalMs: Number(v) })
                }
              >
                <Select.Trigger style={{ width: "100%" }} />
                <Select.Content position="popper">
                  {SYNC_INTERVAL_OPTIONS.map((opt) => (
                    <Select.Item key={opt.value} value={opt.value}>
                      {opt.label}
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select.Root>
            </Field>
          </Grid>

          <Flex gap="2" align="center">
            <Button
              size="2"
              variant="soft"
              onClick={handleTestConnection}
              disabled={testing || !canTest}
            >
              {testing ? "Testing…" : "Test Connection"}
            </Button>
            {caldav?.url ? (
              <Button size="2" variant="soft" color="red" onClick={clearCaldav}>
                Remove CalDAV
              </Button>
            ) : null}
          </Flex>

          {testResult !== null && (
            <Callout.Root color={testResult.ok ? "green" : "red"} size="1">
              <Callout.Icon>
                {testResult.ok ? <CheckCircle size={14} /> : <XCircle size={14} />}
              </Callout.Icon>
              <Callout.Text>
                {testResult.ok
                  ? `Connected. Found ${testResult.calendars.length} calendar${testResult.calendars.length !== 1 ? "s" : ""}${testResult.calendars.length > 0 ? ": " + testResult.calendars.map((c) => c.displayName ?? c.url).join(", ") : ""}.`
                  : testResult.message}
              </Callout.Text>
            </Callout.Root>
          )}

          <Callout.Root color="gray" size="1" variant="soft">
            <Callout.Icon>
              <Info size={14} />
            </Callout.Icon>
            <Callout.Text>
              CalDAV is optional. Calendar events from email invites and manually created
              events are always stored locally.
            </Callout.Text>
          </Callout.Root>
        </Flex>

        {isExistingAccount && (
          <CalendarFeedSection
            accountId={editingAccount.id}
            isActive={isActive}
            accountDateFormat={editingAccount.settings?.appearance?.dateFormat}
            apiFetch={apiFetch}
          />
        )}
      </Flex>

      <Flex
        justify="end"
        align="center"
        gap="3"
        wrap="wrap"
        style={{ paddingTop: "var(--space-3)", borderTop: "1px solid var(--gray-a5)" }}
      >
        <Button size="2" variant="soft" color="gray" onClick={onClose}>
          {saveDisabled ? "Close" : "Cancel"}
        </Button>
        <Button size="2" onClick={onSave} disabled={saveDisabled}>
          Save
        </Button>
      </Flex>
    </Flex>
  );
}
