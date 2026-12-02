import { describe, expect, test } from "bun:test";
import { splitIcsContentLine } from "./icsContentLine";

describe("splitIcsContentLine", () => {
  test("splits at the first colon when there are no parameters", () => {
    expect(splitIcsContentLine("SUMMARY:Planning: part two; notes")).toEqual({
      name: "SUMMARY",
      params: [],
      value: "Planning: part two; notes"
    });
  });

  test("returns the parameters as written", () => {
    expect(
      splitIcsContentLine("ATTENDEE;CN=Jane Example;PARTSTAT=ACCEPTED:mailto:jane@example.test")
    ).toEqual({
      name: "ATTENDEE",
      params: ["CN=Jane Example", "PARTSTAT=ACCEPTED"],
      value: "mailto:jane@example.test"
    });
  });

  test("keeps a colon or semicolon inside a quoted parameter value", () => {
    expect(
      splitIcsContentLine('ATTENDEE;CN="Example; Jane: Home";RSVP=TRUE:mailto:jane@example.test')
    ).toEqual({
      name: "ATTENDEE",
      params: ['CN="Example; Jane: Home"', "RSVP=TRUE"],
      value: "mailto:jane@example.test"
    });
  });

  test("reads every quoted value of a list", () => {
    expect(
      splitIcsContentLine(
        'ATTENDEE;MEMBER="mailto:a@example.test","mailto:b@example.test":mailto:c@example.test'
      )
    ).toEqual({
      name: "ATTENDEE",
      params: ['MEMBER="mailto:a@example.test","mailto:b@example.test"'],
      value: "mailto:c@example.test"
    });
  });

  test("reads a quote inside a value as text", () => {
    expect(
      splitIcsContentLine('ATTENDEE;CN=5" Screen;RSVP=TRUE:mailto:room@example.test')
    ).toEqual({
      name: "ATTENDEE",
      params: ['CN=5" Screen', "RSVP=TRUE"],
      value: "mailto:room@example.test"
    });
    expect(
      splitIcsContentLine('ATTENDEE;CN=Lee "LJ: x" Example:mailto:lee@example.test')
    ).toEqual({
      name: "ATTENDEE",
      params: ['CN=Lee "LJ'],
      value: ' x" Example:mailto:lee@example.test'
    });
  });

  test("reads an opening quote that never closes as text", () => {
    expect(splitIcsContentLine('ATTENDEE;CN="Jane:mailto:jane@example.test')).toEqual({
      name: "ATTENDEE",
      params: ['CN="Jane'],
      value: "mailto:jane@example.test"
    });
  });

  test("does not pair an unclosed quote with a quote in the property value", () => {
    expect(splitIcsContentLine('DESCRIPTION;X-NOTE="draft:Use the "blue" room')).toEqual({
      name: "DESCRIPTION",
      params: ['X-NOTE="draft'],
      value: 'Use the "blue" room'
    });
  });

  test("returns null for a line without a value", () => {
    expect(splitIcsContentLine("NOT A CONTENT LINE")).toBeNull();
    expect(splitIcsContentLine("")).toBeNull();
  });
});
