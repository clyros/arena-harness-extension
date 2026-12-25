'use strict';
const http = require('node:http');
const crypto = require('node:crypto');
const { URL } = require('node:url');
function buildHtml(token) {
  const safeToken = JSON.stringify(token);
  return '<!doctype html><html lang="en"><head><meta charset="utf-8" /><title>WebChat Harness Control Plane</title><style>body{margin:0;font-family:system-ui,sans-serif;background:#0f1115;color:#e6e9ef}header{display:flex;justify-content:space-between;padding:14px 20px;background:#171a21;border-bottom:1px solid #262b36}main{max-width:1100px;margin:0 auto;padding:20px;display:grid;gap:16px}.grid{display:grid;grid-template-columns:1fr 1fr;gap:16px}section{background:#171a21;border:1px solid #262b36;border-radius:10px;padding:14px}h2{margin:0 0 10px;font-size:13px;text-transform:uppercase;color:#8b93a7}.card{border:1px solid #262b36;border-radius:8px;padding:10px;margin-bottom:8px}.row{display:flex;justify-content:space-between;align-items:center;gap:8px}.badge{font-size:11px;padding:2px 7px;border-radius:99px;background:#232834}button,input,select{background:#0f1115;color:#e6e9ef;border:1px solid #262b36;border-radius:6px;padding:5px 9px;font-size:12px}pre{margin:6px 0 0;padding:8px;background:#0f1115;border-radius:6px;font-size:12px;white-space:pre-wrap;word-break:break-word}</style></head><body><header><strong>WebChat Harness &bull; Control Plane</strong><span id="meta">Connecting...</span></header><main><div class="grid"><section><h2>Background Jobs</h2><div id="jobs"></div></section><section><h2>MCP Servers</h2><div id="mcp"></div></section></div><section><h2>Browser Sessions</h2><div id="tabs"></div></section><section><div class="row"><h2>Audit Log</h2><div><input id="q" placeholder="Filter..." /><select id="t"><option value="">All</option><option value="shell">shell</option><option value="shell_bg">shell_bg</option><option value="mcp">mcp</option></select></div></div><div id="audit"></div></section></main><script>const TOKEN=' + safeToken + ';if(location.search.includes("token="))history.replaceState({},document.title,location.pathname);async function api(p,o){o=o||{};const r=await fetch(p,Object.assign({},o,{headers:Object.assign({Authorization:"Bearer "+TOKEN,"Content-Type":"application/json"},o.headers||{})}));if(!r.ok)throw new Error(r.status);return r.json();}function esc(s){return String(s==null?"":s).replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;"}[c]));}function render(s){document.getElementById("meta").textContent="PID "+s.pid+" • Uptime "+s.uptimeSec+"s";document.getElementById("jobs").innerHTML=(s.bgJobs&&s.bgJobs.length)?s.bgJobs.map(j=>"<div class=card><div class=row><strong>"+esc(j.id)+"</strong><div><span class=badge>"+(j.running?"RUNNING":"EXITED")+"</span>"+(j.running?" <button onclick=killJob(\'"+esc(j.id)+"\')>Kill</button>":"")+"</div></div><pre>"+esc(j.command)+"</pre></div>").join(""):"No active jobs";document.getElementById("mcp").innerHTML=(s.mcpServers&&s.mcpServers.length)?s.mcpServers.map(m=>"<div class=card><div class=row><strong>"+esc(m.name)+"</strong><div><span class=badge>"+(m.connected?"CONNECTED":"OFFLINE")+"</span> <button onclick=restartMcp(\'"+esc(m.name)+"\')>Restart</button></div></div></div>").join(""):"No MCP servers";document.getElementById("tabs").innerHTML=(s.tabs&&s.tabs.length)?s.tabs.map(t=>"<div class=card><strong>"+esc(t.provider)+"</strong> #"+esc(t.tabId)+" • "+esc(t.workspace||"")+"</div>").join(""):"No active sessions";document.getElementById("audit").innerHTML=(s.recentAudit&&s.recentAudit.length)?s.recentAudit.map(e=>"<div class=card><div class=row><span><span class=badge>"+esc(e.type)+"</span> <strong>"+esc(e.summary)+"</strong></span><span class=badge>"+(e.ok?"OK":"ERR")+"</span></div>"+(e.outputPreview?"<pre>"+esc(e.outputPreview)+"</pre>":"")+"</div>").join(""):"No audit entries";}async function refresh(){const q=document.getElementById("q").value,t=document.getElementById("t").value,s=await api("/api/state");if(q||t){const f=await api("/api/audit/search?q="+encodeURIComponent(q)+"&type="+encodeURIComponent(t));s.recentAudit=f.entries;}render(s);}window.killJob=async id=>{await api("/api/jobs/"+encodeURIComponent(id)+"/kill",{method:"POST"});refresh();};window.restartMcp=async n=>{await api("/api/mcp/"+encodeURIComponent(n)+"/restart",{method:"POST"});refresh();};document.getElementById("q").oninput=refresh;document.getElementById("t").onchange=refresh;refresh();new EventSource("/api/events?token="+encodeURIComponent(TOKEN)).onmessage=refresh;</script></body></html>';
}
class DashboardServer {
  constructor(deps = {}) {
    this.auditLog = deps.auditLog || null;
    this.getBgJobs = deps.getBgJobs || (() => new Array());
    this.killBgJob = deps.killBgJob || (async () => ({ ok: false, error: 'Not supported' }));
    this.getMcpServers = deps.getMcpServers || (() => new Array());
    this.restartMcpServer = deps.restartMcpServer || (async () => ({ ok: false, error: 'Not supported' }));
    this.tabs = new Array();
    this.token = deps.token || crypto.randomBytes(32).toString('hex');
    this.startedAt = Date.now();
    this.server = null;
    this.port = null;
    this.sseClients = new Set();
    if (this.auditLog && typeof this.auditLog.on === 'function') {
      this._onAuditEntry = (entry) => this.broadcast('audit', entry);
      this.auditLog.on('entry', this._onAuditEntry);
    }
  }
  setTabs(tabs) { this.tabs = Array.isArray(tabs) ? tabs : new Array(); this.broadcast('tabs', { count: this.tabs.length }); }
  broadcast(event, data) {
    const payload = 'event: message\ndata: ' + JSON.stringify({ event, data }) + '\n\n';
    for (const res of this.sseClients) { try { res.write(payload); } catch { this.sseClients.delete(res); } }
  }
  _isAuthorized(req, urlObj) { return req.headers.authorization === 'Bearer ' + this.token || urlObj.searchParams.get('token') === this.token; }
  _sendJson(res, status, body) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); }
  _getSnapshot() { return { pid: process.pid, uptimeSec: Math.floor((Date.now() - this.startedAt) / 1000), bgJobs: this.getBgJobs(), mcpServers: this.getMcpServers(), tabs: this.tabs, recentAudit: this.auditLog ? this.auditLog.readRecent(50) : new Array() }; }
  async _handleRequest(req, res) {
    const urlObj = new URL(req.url, 'http://127.0.0.1');
    const pathname = urlObj.pathname;
    if (!this._isAuthorized(req, urlObj)) return this._sendJson(res, 401, { ok: false, error: 'Unauthorized' });
    if (req.method === 'GET' && pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'self' 'unsafe-inline'; connect-src 'self'", 'X-Frame-Options': 'DENY', 'Cache-Control': 'no-store' });
      return res.end(buildHtml(this.token));
    }
    if (req.method === 'GET' && pathname === '/api/state') return this._sendJson(res, 200, this._getSnapshot());
    if (req.method === 'GET' && pathname === '/api/audit/search') {
      const entries = this.auditLog ? this.auditLog.readRecent(Math.min(Number(urlObj.searchParams.get('limit')) || 100, 500), { q: urlObj.searchParams.get('q') || '', type: urlObj.searchParams.get('type') || '', cwd: urlObj.searchParams.get('cwd') || '' }) : new Array();
      return this._sendJson(res, 200, { ok: true, entries });
    }
    if (req.method === 'GET' && pathname === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write('data: {"event":"connected"}\n\n');
      this.sseClients.add(res);
      return req.on('close', () => this.sseClients.delete(res));
    }
    const killMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/kill$/);
    if (req.method === 'POST' && killMatch) {
      const id = decodeURIComponent(killMatch.at(1));
      const result = await this.killBgJob(id);
      if (this.auditLog) this.auditLog.record({ type: 'shell_bg', summary: 'Killed background job ' + id, ok: Boolean(result && result.ok), exitCode: result && result.ok ? 0 : 1 });
      return this._sendJson(res, result && result.ok ? 200 : 404, result || { ok: false });
    }
    const mcpMatch = pathname.match(/^\/api\/mcp\/([^/]+)\/restart$/);
    if (req.method === 'POST' && mcpMatch) {
      const name = decodeURIComponent(mcpMatch.at(1));
      const result = await this.restartMcpServer(name);
      if (this.auditLog) this.auditLog.record({ type: 'mcp', summary: 'Restarted MCP server ' + name, ok: Boolean(result && result.ok), exitCode: result && result.ok ? 0 : 1 });
      return this._sendJson(res, result && result.ok ? 200 : 400, result || { ok: false });
    }
    this._sendJson(res, 404, { ok: false, error: 'Not found' });
  }
  ensureStarted() {
    if (this.server && this.port) return Promise.resolve({ port: this.port, token: this.token, url: 'http://127.0.0.1:' + this.port + '/?token=' + this.token });
    return new Promise((resolve, reject) => {
      this.server = http.createServer((req, res) => this._handleRequest(req, res).catch((err) => this._sendJson(res, 500, { ok: false, error: err.message })));
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', () => { this.port = this.server.address().port; resolve({ port: this.port, token: this.token, url: 'http://127.0.0.1:' + this.port + '/?token=' + this.token }); });
    });
  }
  async stop() {
    if (this.auditLog && this._onAuditEntry) this.auditLog.off('entry', this._onAuditEntry);
    for (const res of this.sseClients) { try { res.end(); } catch {} }
    this.sseClients.clear();
    if (!this.server) return;
    await new Promise((resolve) => this.server.close(() => resolve()));
    this.server = null;
    this.port = null;
  }
}
module.exports = { DashboardServer };


