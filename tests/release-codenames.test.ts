import { describe, expect, it } from "vitest";
import {
  formatReleaseVersion,
  getReleaseCodename,
  getReleaseDescriptionKey,
  getReleaseInfo,
} from "../src/core/release-codenames";

describe("release codenames", () => {
  it("names the 0.26.6 release", () => {
    expect(getReleaseCodename("0.26.6")).toBe("Service way");
  });

  it("carries a description key alongside the codename", () => {
    expect(getReleaseInfo("0.26.6")).toEqual({
      codename: "Service way",
      descriptionKey: "web.release.0_26_6",
    });
    expect(getReleaseDescriptionKey("0.26.6")).toBe("web.release.0_26_6");
  });

  it("names the 0.26.7 release", () => {
    expect(getReleaseCodename("0.26.7")).toBe("core-ore");
    expect(getReleaseInfo("0.26.7")).toEqual({
      codename: "core-ore",
      descriptionKey: "web.release.0_26_7",
    });
    expect(getReleaseDescriptionKey("0.26.7")).toBe("web.release.0_26_7");
  });

  it("names the 0.27.2 release", () => {
    expect(getReleaseCodename("0.27.2")).toBe("@corp vibes");
    expect(getReleaseInfo("0.27.2")).toEqual({
      codename: "@corp vibes",
      descriptionKey: "web.release.0_27_2",
    });
    expect(getReleaseDescriptionKey("0.27.2")).toBe("web.release.0_27_2");
  });

  it("returns null for a version without a codename", () => {
    expect(getReleaseCodename("0.26.5")).toBeNull();
    expect(getReleaseCodename("0.26.8")).toBeNull();
    expect(getReleaseCodename("0.27.1")).toBeNull();
    expect(getReleaseDescriptionKey("0.26.5")).toBeNull();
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
