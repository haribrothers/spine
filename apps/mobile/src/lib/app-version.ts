import Constants from "expo-constants";
import { isPrerelease } from "@spine/shared";
import { CLIENT_VERSION_HEADER, TWO_FACTOR_CLIENT_HEADER } from "@spine/shared/mobile";
import { t } from "./i18n";

/** The marketing version sent as `X-Spine-Client-Version` (D-071): `X.Y.Z`, as the stores take it. */
export const APP_VERSION: string = Constants.expoConfig?.version ?? "1.0.0";

/** On every request: which app this is, and that it can ask for a two-factor code (US-MOB-32). */
export const CLIENT_HEADERS = { [CLIENT_VERSION_HEADER]: APP_VERSION, [TWO_FACTOR_CLIENT_HEADER]: "1" };

/** US-MOB-28 — the product version this build is, `1.0.0-beta.1` for a beta (app.config.js). */
export const SPINE_VERSION: string = (Constants.expoConfig?.extra?.spineVersion as string | undefined) ?? APP_VERSION;

/** The store build number, shown next to the version on Profile. */
export const APP_BUILD: string | null =
  (Constants.expoConfig?.ios?.buildNumber ?? Constants.expoConfig?.android?.versionCode?.toString()) || null;

/** Profile's version line: "Spine 1.0.0-beta.1 (12) · Beta". */
export function versionLine(version: string = SPINE_VERSION, build: string | null = APP_BUILD): string {
  return `Spine ${version}${build ? ` (${build})` : ""}${isPrerelease(version) ? ` · ${t("mobileApp.version.beta")}` : ""}`;
}
