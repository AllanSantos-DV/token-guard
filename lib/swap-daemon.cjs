#!/usr/bin/env node
'use strict';
/** Troca o daemon num processo à parte e imprime o resultado em JSON: o prazo de um hook não a corta no meio. */

const { swapDaemon } = require('./daemon-client.cjs');

process.stdout.on('error', () => {});
swapDaemon()
  .catch((err) => ({ ok: false, error: err.message }))
  .then((result) => process.stdout.write(JSON.stringify(result)));
