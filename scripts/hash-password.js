// Usage: npm run hash-password            (prompts, input hidden)
// Prints a value for ADMIN_PASSWORD_HASH. The password itself is never stored.
import readline from 'node:readline';
import { Writable } from 'node:stream';
import { hashPassword } from '../src/password.js';

const muted = new Writable({ write(_c, _e, cb) { cb(); } });
const rl = readline.createInterface({ input: process.stdin, output: muted, terminal: true });
process.stdout.write('New password (min 12 characters): ');
rl.question('', (pw) => {
  rl.close();
  process.stdout.write('\n');
  if (!pw || pw.length < 12) {
    console.error('Password must be at least 12 characters.');
    process.exit(1);
  }
  console.log('\nADMIN_PASSWORD_HASH=' + hashPassword(pw));
});
