#!/usr/bin/env node
import { hashPassword } from './auth.mjs';

const password = process.argv[2];
if (!password || password.length < 10) {
  console.error('Usage: npm run hash-password -- "at-least-10-characters"');
  process.exit(1);
}
console.log('FLOW_AUTH_PASSWORD_HASH=' + await hashPassword(password));
