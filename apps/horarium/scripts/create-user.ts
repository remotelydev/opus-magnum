// Create a login. The password is read from the CLINIC_PASSWORD env var so it does not
// land in shell history as an argument.
//   CLINIC_PASSWORD=... pnpm --filter horarium user:create <login> <role> "<Full name>" [--features=hidden_reports] [--keep-password]
// --features switches on things for this login only (hidden_reports: reports the clinic does not use yet).
// The password is a temporary one: the person sets their own right after the first login, and nothing else
// works until they do. --keep-password skips that (e.g. a login for a script or a test).
import { createUser, ROLES, type Role } from "../src/auth.js";
import { createPool, migrate } from "../src/db.js";

const args = process.argv.slice(2);
const features = args.find((a) => a.startsWith("--features="))?.slice("--features=".length).split(",").filter(Boolean) ?? [];
const keepPassword = args.includes("--keep-password");
const [loginName, role, name] = args.filter((a) => !a.startsWith("--"));
const password = process.env.CLINIC_PASSWORD ?? "";
if (!loginName || !role || !name || !ROLES.includes(role as Role)) {
  console.error(`usage: CLINIC_PASSWORD=... user:create <login> <${ROLES.join("|")}> "<Full name>" [--features=hidden_reports] [--keep-password]`);
  process.exit(1);
}

const db = createPool();
try {
  await migrate(db);
  const id = await createUser(db, { login: loginName, role: role as Role, name, password, features, mustChangePassword: !keepPassword });
  console.log(
    `created user ${loginName} (id ${id}, role ${role}${features.length ? `, features ${features.join(",")}` : ""}${keepPassword ? "" : ", must set own password at first login"})`,
  );
} finally {
  await db.end();
}
