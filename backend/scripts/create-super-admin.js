'use strict';

/**
 * npm run seed:super-admin
 *
 * Interactively creates a Super Admin account. The password is typed at the
 * console (hidden) and never stored anywhere except as an Argon2id hash.
 */

const readline = require('node:readline');
const db = require('../src/config/database');
const { createSuperAdmin, countSuperAdmins } = require('../src/services/bootstrap.service');
const f = require('../src/validators/common.validators');

function ask(rl, question) {
  return new Promise((resolve) => rl.question(question, (answer) => resolve(answer.trim())));
}

/** Prompt without echoing what is typed (shows * instead). */
function askHidden(rl, question) {
  return new Promise((resolve) => {
    process.stdout.write(question);
    rl.muted = true;
    rl.question('', (answer) => {
      rl.muted = false;
      process.stdout.write('\n');
      resolve(answer);
    });
  });
}

/** Keep asking until the value passes the schema. */
async function askValid(rl, question, schema, { hidden = false } = {}) {
  for (;;) {
    const raw = hidden ? await askHidden(rl, question) : await ask(rl, question);
    const result = schema.safeParse(raw);
    if (result.success) return result.data;
    console.log(`  ✘ ${result.error.issues[0].message}`);
  }
}

async function main() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  rl._writeToOutput = function writeToOutput(text) {
    if (!rl.muted) rl.output.write(text);
    else if (text !== '\r\n' && text !== '\n') rl.output.write('*');
  };

  try {
    const existing = await countSuperAdmins();
    console.log('\nCreate an AfriCart Super Admin');
    console.log('==============================');
    if (existing > 0) console.log(`Note: ${existing} Super Admin account(s) already exist.\n`);

    const fullName = await askValid(rl, 'Full name: ', f.fullName);
    const email = await askValid(rl, 'Email: ', f.email);
    const phone = await askValid(rl, 'Kenyan mobile number (e.g. 0712345678): ', f.kenyanPhone);
    let password;
    for (;;) {
      password = await askValid(rl, 'Password (min 8, letters + numbers): ', f.newPassword, { hidden: true });
      const confirm = await askHidden(rl, 'Confirm password: ');
      if (confirm === password) break;
      console.log('  ✘ Passwords do not match. Try again.');
    }

    const user = await createSuperAdmin({ fullName, email, phone, password });
    console.log(`\n✔ Super Admin created: ${user.full_name} <${user.email}>`);
    console.log('  Sign in to the admin dashboard with this email and password.');
  } finally {
    rl.close();
    await db.close();
  }
}

main().catch((err) => {
  console.error(`\n✘ ${err.message}`);
  process.exitCode = 1;
});
