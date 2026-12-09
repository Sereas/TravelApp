import { describe, it, expect } from "vitest";
import { posthogSourcemapOptions } from "./posthog-sourcemaps.mjs";

const prod = {
  POSTHOG_SOURCEMAPS_API_KEY: "phx_secretkey",
  POSTHOG_PROJECT_ID: "390654",
  VERCEL_ENV: "production",
  VERCEL_GIT_COMMIT_SHA: "abc123def",
};

describe("posthogSourcemapOptions", () => {
  it("is disabled for an empty env (local, CI)", () => {
    expect(posthogSourcemapOptions({})).toBeNull();
  });

  it("is disabled on preview and development deployments", () => {
    expect(
      posthogSourcemapOptions({ ...prod, VERCEL_ENV: "preview" })
    ).toBeNull();
    expect(
      posthogSourcemapOptions({ ...prod, VERCEL_ENV: "development" })
    ).toBeNull();
  });

  it("is disabled when VERCEL_ENV is unset even with credentials", () => {
    const { VERCEL_ENV: _omit, ...rest } = prod;
    expect(posthogSourcemapOptions(rest)).toBeNull();
  });

  it("is disabled when the key is missing, empty or blank", () => {
    const { POSTHOG_SOURCEMAPS_API_KEY: _omit, ...rest } = prod;
    expect(posthogSourcemapOptions(rest)).toBeNull();
    expect(
      posthogSourcemapOptions({ ...prod, POSTHOG_SOURCEMAPS_API_KEY: "" })
    ).toBeNull();
    expect(
      posthogSourcemapOptions({ ...prod, POSTHOG_SOURCEMAPS_API_KEY: "  \n " })
    ).toBeNull();
  });

  it("is disabled when the project id is missing or not all digits", () => {
    const { POSTHOG_PROJECT_ID: _omit, ...rest } = prod;
    expect(posthogSourcemapOptions(rest)).toBeNull();
    for (const bad of ["", "abc", "12a", "-5", "1.5", "12 34", "0x10"]) {
      expect(
        posthogSourcemapOptions({ ...prod, POSTHOG_PROJECT_ID: bad })
      ).toBeNull();
    }
  });

  it("returns the full enabled shape on production", () => {
    expect(posthogSourcemapOptions(prod)).toEqual({
      personalApiKey: "phx_secretkey",
      projectId: "390654",
      host: "https://eu.posthog.com",
      sourcemaps: {
        enabled: true,
        releaseName: "shtabtravel",
        releaseVersion: "abc123def",
        deleteAfterUpload: true,
        failOnError: false,
      },
    });
  });

  it("trims the key", () => {
    const opts = posthogSourcemapOptions({
      ...prod,
      POSTHOG_SOURCEMAPS_API_KEY: "  phx_secretkey\n",
    });
    expect(opts?.personalApiKey).toBe("phx_secretkey");
  });

  it("omits releaseVersion when the commit sha is unset", () => {
    const { VERCEL_GIT_COMMIT_SHA: _omit, ...rest } = prod;
    const opts = posthogSourcemapOptions(rest);
    expect(opts).not.toBeNull();
    expect(opts?.sourcemaps).not.toHaveProperty("releaseVersion");
    expect(opts?.sourcemaps.enabled).toBe(true);
  });

  it("never exposes the key outside personalApiKey", () => {
    const opts = posthogSourcemapOptions(prod);
    const { personalApiKey: _key, ...rest } = opts!;
    expect(JSON.stringify(rest)).not.toContain("phx_secretkey");
  });

  it("does not read process.env implicitly", () => {
    expect(posthogSourcemapOptions({})).toBeNull();
  });
});
