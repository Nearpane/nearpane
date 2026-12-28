// Tabdoor service: signaling for agents and browsers, the accounts/dashboard
// API, and the web app. Settings come from the environment (config.ts).

import { createApp } from './app.js';
import { loadConfig } from './config.js';

const cfg = loadConfig();
const app = await createApp(cfg);
await app.listen(cfg.port, cfg.host);
console.log(`Tabdoor listening on http://${cfg.host}:${cfg.port}`);
if (!cfg.turnUrls.length && !cfg.relayToken) console.log('note: no TURN_RELAYS / TURN_URLS or RELAY_TOKEN set; connections that need a relay will fail');
