/**
 * US-AUTH-22 — for someone who has lost their phone and recovery codes, when
 * no Owner can reset it for them. Run on the server, in the API container:
 *
 *   docker compose exec api node apps/api/dist/scripts/turn-off-two-factor.js you@example.com
 */
import { createDb } from "../db/client";
import { turnOffTwoFactor } from "../ops/turn-off-two-factor";

const say = (line: string) => process.stderr.write(`${line}\n`);

async function main(): Promise<number> {
  const email = process.argv[2];
  if (!email || email.startsWith("-")) {
    say("Usage: turn-off-two-factor.js <the email they sign in with>");
    return 2;
  }
  const url = process.env.DATABASE_URL;
  if (!url) {
    say("DATABASE_URL is not set.");
    return 2;
  }
  const result = await turnOffTwoFactor(createDb(url), email);
  if (result === "no_account") say(`No account signs in with ${email}. Nothing was changed.`);
  else if (result === "not_on") say(`Two-factor sign-in isn't on for ${email}. Nothing was changed.`);
  else say(`Two-factor sign-in is off for ${email}, and they're signed out everywhere. They sign in with their password, then turn it on again in Settings.`);
  return result === "done" ? 0 : 1;
}

main()
  .then((code) => process.exit(code))
  .catch((err: unknown) => {
    say(`That didn't work: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
