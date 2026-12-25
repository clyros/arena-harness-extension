// Turns the conversation a chat page is showing into one file: Markdown for reading, JSON for
// anything that wants the turns separately. It only builds text, so it can be tested without a
// browser; reading the page and writing the file are done elsewhere.
//
// A turn is { role: 'user' | 'assistant', text: string, tools?: string[] }, where tools are the
// sentinel ids the extension gave the calls it drew in that turn.
(function (root) {
  'use strict';

  const MAX_SLUG_CHARS = 48;

  // "Hey greeting - DeepSeek" reads badly as a heading and worse as a file name.
  function cleanTitle(title, siteName) {
    const value = String(title || '').trim();
    if (!siteName) return value;
    const escaped = String(siteName).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return value.replace(new RegExp(`\\s*[-–—|]\\s*${escaped}\\s*$`, 'i'), '').trim() || value;
  }

  function slugify(text) {
    return String(text || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, MAX_SLUG_CHARS)
      .replace(/-+$/g, '');
  }

  // Local time, to the second: two exports of the same chat must not overwrite each other.
  function stamp(date) {
    const pad = (value) => String(value).padStart(2, '0');
    return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  }

  // The site's name is the one the page shows ("DeepSeek"), not the provider id, so the same word
  // can be dropped from the title and used at the front of the file name.
  function fileName({ site, title, date, extension }) {
    const parts = [slugify(site), slugify(cleanTitle(title, site)) || 'chat', stamp(date)];
    return `${parts.filter(Boolean).join('-')}.${extension}`;
  }

  // Local time with its offset, so a reader knows when the export was taken without converting from UTC.
  function localTime(date) {
    const pad = (value) => String(value).padStart(2, '0');
    const offset = -date.getTimezoneOffset();
    const sign = offset >= 0 ? '+' : '-';
    const hours = pad(Math.floor(Math.abs(offset) / 60));
    const minutes = pad(Math.abs(offset) % 60);
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
      + `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())} ${sign}${hours}:${minutes}`;
  }

  function countRoles(turns) {
    let user = 0;
    let assistant = 0;
    for (const turn of turns) {
      if (turn.role === 'user') user += 1;
      else if (turn.role === 'assistant') assistant += 1;
    }
    return { user, assistant };
  }

  function describeTurn(turn) {
    return turn.role === 'user' ? 'You' : 'Assistant';
  }

  function toMarkdown({ site, title, url, exportedAt, turns, skipped = 0 }) {
    const clean = cleanTitle(title, site);
    const counts = countRoles(turns);
    const lines = [`# ${clean || 'Chat'}`, ''];
    lines.push(`- Site: ${site || 'unknown'}${url ? ` — ${url}` : ''}`);
    lines.push(`- Exported: ${localTime(exportedAt)}`);
    lines.push(`- Turns: ${turns.length} (${counts.user} you, ${counts.assistant} assistant)`);
    if (skipped) lines.push(`- ${skipped} hidden rows left out: result markers and nudges the extension sent`);
    lines.push('');

    for (const turn of turns) {
      lines.push('---', '');
      lines.push(`## ${describeTurn(turn)}`, '');
      if (turn.tools && turn.tools.length) {
        lines.push(`Tool calls: ${turn.tools.map((id) => `\`${id}\``).join(', ')}`, '');
      }
      const text = String(turn.text || '').trim();
      lines.push(text || '_(no text)_', '');
    }
    return lines.join('\n');
  }

  function toJson({ site, title, url, exportedAt, turns, skipped = 0 }) {
    return `${JSON.stringify({
      schema: 'webchat-harness.chat-export.v1',
      site: site || null,
      title: cleanTitle(title, site),
      url: url || null,
      exported_at: exportedAt.toISOString(),
      skipped_hidden_rows: skipped,
      turns: turns.map((turn) => ({
        role: turn.role,
        text: String(turn.text || ''),
        tools: turn.tools || [],
      })),
    }, null, 2)}\n`;
  }

  const api = { cleanTitle, slugify, stamp, localTime, fileName, toMarkdown, toJson };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DsxChatExport = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
