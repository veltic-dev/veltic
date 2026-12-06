import { expect, it } from "vitest";
import { mb, runningUsing } from "./capacity-format.ts";

it("formats memory in MB below a gigabyte and GB from there", () => {
  expect(mb(512)).toBe("512 MB");
  expect(mb(1393)).toBe("1.4 GB");
});

/* Seen on the 4 GB test server: the dialog said "2 runnings, using 1.4 GB". */
it("says how many workspaces run without pluralizing running", () => {
  expect(runningUsing(1, 207)).toBe("1 running, using 207 MB");
  expect(runningUsing(2, 1393)).toBe("2 running, using 1.4 GB");
});
