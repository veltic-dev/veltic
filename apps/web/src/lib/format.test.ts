import { expect, it } from "vitest";
import { money, relativeTime, timeUntil } from "./format.ts";

it.each([
  [0, "$0.00"],
  [undefined, "$0.00"],
  [0.0025, "$0.0025"],
  [0.00999, "$0.0099"],
  [0.00004, "<$0.0001"],
  [0.01, "$0.01"],
  [0.0189, "$0.02"],
  [2, "$2.00"],
  [12.5, "$12.50"],
])("formats %s dollars as %s, never a small spend as $0.00", (value, label) => {
  expect(money(value)).toBe(label);
});

const now = Date.parse("2026-10-19T12:00:00Z");
const at = (seconds: number) => new Date(now + seconds * 1000).toISOString();

it.each([
  [0, "now"],
  [-59, "now"],
  [30, "now"],
  [-60, "1 min"],
  [-120, "2 min"],
  [-3599, "59 min"],
  [-3600, "1 h"],
  [-10800, "3 h"],
  [-86399, "23 h"],
  [-86400, "Sun"],
  [-518400, "Tue"],
  [-604800, "12 Oct"],
])("formats a finding %i seconds from now as %s", (seconds, label) => {
  expect(relativeTime(at(seconds), now)).toBe(label);
});

it.each([
  [-60, "now"],
  [59, "now"],
  [120, "in 2 min"],
  [3600, "in 1 h"],
  [169200, "in 47 h"],
  [172800, "in 2 days"],
  [604800, "in 7 days"],
])("formats the next run %i seconds away as %s", (seconds, label) => {
  expect(timeUntil(at(seconds), now)).toBe(label);
});
