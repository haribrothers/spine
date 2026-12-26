import { ApiError } from "./api-client";

/** The API's own words, error and field for a refusal: `ApiError.message` is replaced for a 403. */
export const refusal = (err: unknown) => (err instanceof ApiError ? (err.body as { message?: string; error?: string; field?: string } | null | undefined) : null);
