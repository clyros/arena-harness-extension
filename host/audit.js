'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { EventEmitter } = require('node:events');

const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;
const PREVIEW_LIMIT = 1000;
const SECRET_RE = /\b([A-Z0-9_]*(?:TOKEN|SECRET|KEY|PASSWORD|PASSWD|CREDENTIAL|AUTH)[A-Z0-9_]*)\s*=\s*([^\s"'`]+)/gi;

function redactSecrets(text) {
  if (typeof text !== 'string' || !text) return text || '';
  return text.replace(SECRET_RE, '$1=[REDACTED]');
}

function defaultAuditPath() {
  return path.join(os.homedir(), '.dsx', 'audit.jsonl');
}

class AuditLog extends EventEmitter {
  constructor(options = {}) {
    super();
    this.filePath = options.filePath || defaultAuditPath();
    this.maxBytes = options.maxBytes || DEFAULT_MAX_BYTES;
  }

  _ensureDir() {
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  }

  _rotateIfNeeded() {
    try {
      const stat = fs.statSync(this.filePath);
      if (stat.size >= this.maxBytes) {
        const rotated = this.filePath.replace(/\.jsonl$/, '.1.jsonl');
        if (fs.existsSync(rotated)) fs.unlinkSync(rotated);
        fs.renameSync(this.filePath, rotated);
      }
    } catch (err) {
      if (err && err.code !== 'ENOENT') throw err;
    }
  }

  record(entry) {
    this._ensureDir();
    this._rotateIfNeeded();
    const rawOutput = typeof entry.output === 'string' ? entry.output : '';
    const redactedOutput = redactSecrets(rawOutput);
    const normalized = {
      id: entry.id || null,
      ts: entry.ts || new Date().toISOString(),
      durationMs: typeof entry.durationMs === 'number' ? entry.durationMs : null,
      provider: entry.provider || null,
      tabId: entry.tabId ?? null,
      type: entry.type || 'shell',
      cwd: entry.cwd || null,
      summary: redactSecrets(entry.summary || ''),
      exitCode: entry.exitCode ?? null,
      ok: entry.ok !== undefined ? Boolean(entry.ok) : entry.exitCode === 0,
      outputBytes: Buffer.byteLength(rawOutput, 'utf8'),
      outputPreview: redactedOutput.slice(0, PREVIEW_LIMIT),
    };
    fs.appendFileSync(this.filePath, JSON.stringify(normalized) + '\n', 'utf8');
    this.emit('entry', normalized);
    return normalized;
  }

  readRecent(limit = 100, filters = {}) {
    if (!fs.existsSync(this.filePath)) return [];
    const lines = fs.readFileSync(this.filePath, 'utf8').split('\n').filter(Boolean);
    const q = filters.q ? String(filters.q).toLowerCase() : '';
    const type = filters.type ? String(filters.type) : '';
    const cwd = filters.cwd ? String(filters.cwd).toLowerCase() : '';
    const results = [];
    for (let i = lines.length - 1; i >= 0 && results.length < limit; i--) {
      let parsed;
      try { parsed = JSON.parse(lines[i]); } catch { continue; }
      if (type && parsed.type !== type) continue;
      if (cwd && (!parsed.cwd || !parsed.cwd.toLowerCase().includes(cwd))) continue;
      if (q) {
        const hay = [parsed.summary, parsed.outputPreview, parsed.cwd].join(' ').toLowerCase();
        if (!hay.includes(q)) continue;
      }
      results.push(parsed);
    }
    return results;
  }
}

module.exports = { AuditLog, redactSecrets, defaultAuditPath };
