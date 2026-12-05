import { describe, expect, it } from "vitest";
import {
  formatReleaseVersion,
  getReleaseCodename,
} from "../src/core/release-codenames";

describe("release codenames", () => {
  it("names the 0.26.6 release", () => {
    expect(getReleaseCodename("0.26.6")).toBe("Service way");
  });

  it("returns null for a version without a codename", () => {
    expect(getReleaseCodename("0.26.5")).toBeNull();
    expect(getReleaseCodename("0.26.7")).toBeNull();
  });

  it("does not normalize a leading v", () => {
    expect(getReleaseCodename("v0.26.6")).toBeNull();
  });

  it("formats a named version as a human-readable signature", () => {
    expect(formatReleaseVersion("0.26.6")).toBe('0.26.6 "Service way"');
  });

  it("leaves an unnamed version untouched", () => {
    expect(formatReleaseVersion("0.26.5")).toBe("0.26.5");
  });
});
