'use strict';
const { createContext, createServer, startWorkers } = require('./app');
const { seed } = require('./seed');

const ctx = createContext();
const keys = ctx.config.seed ? seed(ctx) : null;
const server = createServer(ctx);
const stop = startWorkers(ctx);
server.listen(ctx.config.port, () => {
  console.log(`\n  Howfar ${ctx.config.stage} running on ${ctx.config.publicUrl}`);
  console.log('  Sign in: 0800 000 0001 · OTP 123456 · PIN 2580 (Amina, Tier 3)');
  if (keys) console.log(`  Demo merchant "Kola's Kicks" (0800 000 0003). Sandbox secret key, shown once:\n    ${keys.secret_key}`);
  if (!process.env.OPS_TOKEN) console.log(`  Ops token for /v1/ops/* this run: ${ctx.config.opsToken}`);
  console.log('');
});
const shutdown = () => { stop(); server.close(() => process.exit(0)); };
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
