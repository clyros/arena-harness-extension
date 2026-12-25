// The one chat site this extension works with, and where its two halves plug in.
//
// A provider has two halves, because the extension runs in two JavaScript worlds on the page:
//   net  runs in the page's own world (page-hook.js). It knows the site's requests, its stream and its history. It
//        publishes itself as DsxProviderNet and does not use this registry: Chrome injects a file once per extension,
//        so a file the extension's world already takes cannot also be loaded in the page's.
//   ui   runs in the extension's world (content.js). It knows the site's layout, selectors and navigation, and
//        registers here with define(id, { ui }).
//
// This build keeps Arena only. `chatPath` names Agent Mode, which is the surface this build is for; a Direct chat
// still works through its own sidebar link, and content.js opens that link by its real href when it is on the page.
// SITES holds the plain facts the ui half and the background script share.
(function (root) {
  'use strict';

  const SITES = {
    arena: {
      id: 'arena',
      name: 'Arena',
      host: 'arena.ai',
      origin: 'https://arena.ai',
      // Agent Mode keeps its chats at /agent/<id>. Direct comparisons live at /c/<id>, which
      // directChatPath records; the ui half reads the href of the chat's own sidebar link first.
      chatPath: '/agent/{id}',
      directChatPath: '/c/{id}',
      newChatPath: '/agent',
      assistant: 'Arena',
      // Agent Mode does not publish a model name: its Model control says "Model" and is disabled
      // ("Coming soon"), so the model row reads the page's own mode instead of claiming a model.
      model: 'Arena Agent',
      // Arena publishes no window per model, so the provider answers one from the model's family and 0 when it
      // does not know it. 0 here means "no ceiling to show", not "no room".
      contextWindow: 0,
      // What a tab of this site runs. The stale-script guard hashes exactly these: a build that changed under
      // an open tab is caught by comparing the hash of the files that tab loaded, which differ per site.
      files: ['content.js', 'page-hook.js', 'lib/protocol.js', 'providers/arena/stream.js', 'providers/arena/net.js'],
      // A live tool call's id is `<message-id>-<ordinal>`, and a recovered call reuses that namespace so the
      // execution guard rejects a replay. A site that names its calls some other way leaves this out.
      adoptIdentity: 'message-offset',
    },
  };

  // The pattern the manifest loads a site's halves on. Arena owns its whole origin.
  function contentMatchOf(site) {
    return site.contentMatch || `${site.origin}/*`;
  }

  const parts = {};

  // Adds what a provider brings to its entry. Calling it again for the same id merges.
  function define(id, part) {
    if (!SITES[id]) throw new Error(`Unknown provider: ${id}`);
    parts[id] = Object.assign(parts[id] || { ...SITES[id] }, part);
    return parts[id];
  }

  function siteForHost(host) {
    return Object.values(SITES).find((site) => site.host === host) || null;
  }

  function siteForOrigin(origin) {
    return Object.values(SITES).find((site) => site.origin === origin) || null;
  }

  // The provider of the page the script is running on, or null on a page of no known site.
  function current() {
    const hostname = root.location && root.location.hostname;
    const site = siteForHost(hostname);
    return site ? parts[site.id] || { ...site } : null;
  }

  // The address of a chat on a site, as a path. `vars` fills any other placeholder the site's template names.
  function chatPath(site, id, vars = {}) {
    let path = site.chatPath.replace('{id}', encodeURIComponent(id));
    for (const [key, value] of Object.entries(vars)) path = path.replace(`{${key}}`, encodeURIComponent(String(value)));
    return path;
  }

  const api = {
    SITES,
    define,
    current,
    siteForHost,
    siteForOrigin,
    chatPath,
    contentMatchOf,
    origins: () => Object.values(SITES).map((site) => site.origin),
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DsxProviders = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
