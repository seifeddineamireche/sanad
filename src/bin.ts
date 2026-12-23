#!/usr/bin/env node
import { main } from './cli.js';

// "sanad check ... | head" closes the pipe before everything is written. That is not a failed check,
// so the exit code stays the one of the report.
process.stdout.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code !== 'EPIPE') throw err;
});

process.exitCode = await main(process.argv.slice(2));
