// Clear a login's second factor (lost phone, or an admin's own: the app does not let admins reset
// themselves). The person sets up the authenticator app again at the next login.
//   pnpm --filter horarium user:reset-2fa <login>
import { createPool, migrate, audit } from "../src/db.js";
import { resetTwoFactor } from "../src/two-factor.js";

const loginName = process.argv[2]?.toLowerCase();
if (!loginName) {
  console.error("usage: user:reset-2fa <login>");
  process.exit(1);
}
const db = createPool();
try {
  await migrate(db);
  const { rows } = await db.query<{ id: number }>("SELECT id FROM users WHERE login = $1", [loginName]);
  if (!rows[0] || !(await resetTwoFactor(db, rows[0].id))) {
    console.error(`no login ${loginName}`);
    process.exit(1);
  }
  await audit(db, null, "user.2fa_reset", "user", rows[0].id, { via: "server command" });
  console.log(`2FA cleared for ${loginName}; they set it up again at the next login`);
} finally {
  await db.end();
}
