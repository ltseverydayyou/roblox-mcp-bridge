const http = require('node:http');
const path = require('node:path');
const mode = path.basename(process.cwd());
if (process.env.ROBLOX_MCP_HTTP !== 'true') {
  console.error('HTTP_TRANSPORT_REQUIRED');
  process.exit(8);
}
if (mode === 'exit') {
  console.error('MISSING_TEST_DEPENDENCY');
  process.exit(7);
}
const delay = mode === 'slow' ? 2200 : mode === 'cancel' || mode === 'timeout' ? 20000 : 0;
const server = http.createServer((req, res) => {
  res.writeHead(200, {'Content-Type': 'application/json'});
  res.end(JSON.stringify(mode === 'foreign' ? {unrelated: true} : {role: 'Primary', startedAt: 1, clientCount: 0}));
});
setTimeout(() => server.listen(Number(process.env.ROBLOX_MCP_PORT), '127.0.0.1'), delay);
