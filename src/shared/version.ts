/**
 * Version arithmetic for deciding when the guide is worth showing.
 *
 * A fresh install needs it, and so does an update that crosses a major
 * version — those are the ones that change something a returning user would
 * notice. Everything smaller updates quietly, because a guide that reappears
 * on every patch is a interruption rather than a welcome.
 */

/** The leading number of a version, e.g. `"3.0.0"` becomes `3`. */
export function majorVersion(version: string | undefined): number {
  const major = Number.parseInt((version ?? "0").split(".")[0] ?? "0", 10);
  return Number.isNaN(major) ? 0 : major;
}

export type InstallDetails = {
  reason: string;
  previousVersion?: string;
};

/**
 * Whether this install or update should open the first-run guide.
 *
 * @param details What `runtime.onInstalled` reported.
 * @param currentVersion The version now running, from the manifest.
 */
export function shouldOpenGuide(
  details: InstallDetails,
  currentVersion: string,
): boolean {
  if (details.reason === "install") return true;
  if (details.reason !== "update") return false;
  return majorVersion(currentVersion) > majorVersion(details.previousVersion);
}
