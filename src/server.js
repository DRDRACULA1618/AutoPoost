import { createServer } from 'node:http';
import { createApp } from './app.js';
import { readConfig } from './config.js';

const config = readConfig();
const { app } = await createApp(config);
const server = createServer({ requestTimeout: 60 * 60 * 1000 }, app);
server.listen(config.port, config.host, () => {
  console.log('AutoPoost · ' + config.origin + (config.demo ? ' · mode démo' : ' · mode YouTube'));
});
