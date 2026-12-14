#!/usr/bin/env node

const { runCli } = require('./cli.cjs');

runCli(process.argv, process.cwd()).catch(err => {
  console.error(err);
  process.exitCode = 1;
});
