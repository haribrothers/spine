import type { BusinessDeleted } from "@spine/shared";

/** Where the browser goes once the business is deleted (US-SET-35). Signed out: nobody has an account any more. */
export const BUSINESS_DELETED_PATH = "/business-deleted";

const KEY = "spine.business.deleted";

/** Nothing of the business is left on the server to ask, so this tab carries what the last page says. */
export function rememberDeletedBusiness(result: BusinessDeleted): void {
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify(result));
  } catch {
    // Private browsing: the page still says the business is gone, without its name or backup.
  }
}

export function deletedBusiness(): BusinessDeleted | null {
  try {
    return JSON.parse(window.sessionStorage.getItem(KEY) ?? "null") as BusinessDeleted | null;
  } catch {
    return null;
  }
}
