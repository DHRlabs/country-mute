(() => {
  const nativeFetch = window.fetch.bind(window);
  const xhrOpen = XMLHttpRequest.prototype.open;
  const xhrHeader = XMLHttpRequest.prototype.setRequestHeader;
  const xhrSend = XMLHttpRequest.prototype.send;
  const xhrRequests = new WeakMap();
  const handlePattern = /^[a-z0-9_]{1,15}$/i;
  const idPattern = /^\d+$/;
  const assetPattern = /^https:\/\/abs\.twimg\.com\/x-web\/x-web\/(?:assets\/)?[\w.~\-]+\.js$/;
  const entryPattern = /\/entry-client(?:-[\w.~\-]+)?\.js$/;
  const readPattern = /Timeline|Search|TweetDetail|TweetResult|UserBy|UserTweets|AboutAccount|Followers|Following|Retweeters|Favoriters|Likes/;
  const cacheAge = 30 * 24 * 60 * 60 * 1000;
  const maxDiscoveries = 5;
  const maxRelations = 5_000;
  const writeWait = 30_000;
  const providerValues = {
    __relay_internal__pv__xclientsfeaturesappviewerisloggedinrelayprovider: true,
    __relay_internal__pv__xclientsfeaturesappviewercansendmoneyrelayprovider: false
  };
  const relations = new Map();
  let observedQuery;
  let foundQuery;
  let discoveries = 0;
  let apiBase;
  let authorization;
  let port;
  let relationViewer;
  let writes = 0;

  function cookie(name) {
    const value = document.cookie.split(/;\s*/).find(part => part.startsWith(name + "="));
    try {
      return value ? decodeURIComponent(value.slice(name.length + 1)) : "";
    } catch {
      return "";
    }
  }

  function viewerId() {
    return cookie("twid").match(/^u=(\d+)$/)?.[1];
  }

  // A follow or mute write names the new state of one account.
  function writeEffect(path, name) {
    const rest = path.match(/^\/1\.1\/(friendships|mutes\/users)\/(create|destroy)\.json$/);
    const named = name?.match(/^(Un)?(follow|mute)/i);
    const kind = rest ? (rest[1] === "friendships" ? "follow" : "mute") : named?.[2].toLowerCase();
    if (!kind) return undefined;
    return { [kind === "follow" ? "following" : "muting"]: rest ? rest[2] === "create" : !named[1] };
  }

  function apiRequest(input, method) {
    try {
      const url = new URL(input, location.href);
      const sameOrigin = url.origin === location.origin || url.origin === "https://x.com";
      if (!sameOrigin && url.origin !== "https://api.x.com") return null;
      const prefix = sameOrigin ? "/i/api" : "";
      if (!url.pathname.startsWith(prefix + "/")) return null;
      const path = url.pathname.slice(prefix.length);
      const graphql = path.match(/^\/graphql\/([\w-]+)\/(\w+)$/);
      const rest = /^\/1\.1\/(?:mutes\/users\/(?:create|destroy)|friendships\/(?:create|destroy|update)|account\/[^/]+|help\/settings)\.json$/.test(path);
      if (!graphql && !rest) return null;
      const effect = String(method).toUpperCase() === "POST" ? writeEffect(path, graphql?.[2]) : undefined;
      return { url, graphql, base: url.origin + prefix, effect };
    } catch {
      return null;
    }
  }

  function capture(request, header) {
    if (typeof header !== "string" || !/^Bearer\s+\S+$/i.test(header)) return;
    authorization = header;
    apiBase = request.base;
    if (request.graphql?.[2] !== "AboutAccountQuery") return;
    try {
      const { screenName, ...variables } = JSON.parse(request.url.searchParams.get("variables"));
      observedQuery = { id: request.graphql[1], variables };
    } catch {
      // The page sent variables in another shape.
    }
  }

  function accountId(account) {
    if (typeof account?.rest_id === "string" && idPattern.test(account.rest_id)) return account.rest_id;
    if (typeof account?.id !== "string") return undefined;
    if (idPattern.test(account.id)) return account.id;
    try {
      return atob(account.id).match(/^User:(\d+)$/)?.[1];
    } catch {
      return undefined;
    }
  }

  function accountHandle(account) {
    const name = account?.core?.screen_name ?? account?.legacy?.screen_name ?? account?.screen_name;
    return typeof name === "string" && handlePattern.test(name) ? name.toLowerCase() : undefined;
  }

  function syncViewer(id) {
    if (relationViewer === id) return;
    relations.clear();
    relationViewer = id;
    port?.postMessage({ viewerId: id, relationships: [], reset: true });
  }

  // Newer X data replaces older data for one account; other accounts are untouched.
  function update(userId, patch, at, handle) {
    const entry = relations.get(userId) ?? { userId, at: 0 };
    if (at < entry.at) return null;
    for (const key of ["following", "muting"]) {
      if (typeof patch[key] === "boolean") entry[key] = at === entry.at && entry[key] === true ? true : patch[key];
    }
    if (handle) entry.handle = handle;
    entry.at = at;
    relations.delete(userId);
    relations.set(userId, entry);
    if (relations.size > maxRelations) relations.delete(relations.keys().next().value);
    return entry;
  }

  function collect(data, id, at) {
    if (!data || !id || id !== viewerId()) return;
    syncViewer(id);
    const updates = new Map();
    const stack = [data];
    while (stack.length) {
      const row = stack.pop();
      if (!row || typeof row !== "object") continue;
      const perspective = row.relationship_perspectives;
      const follows = [perspective?.following, row.is_following];
      const following = follows.includes(true) ? true : follows.includes(false) ? false : undefined;
      const muting = perspective?.muting;
      const userId = (typeof following === "boolean" || typeof muting === "boolean") && accountId(row);
      const entry = userId && update(userId, { following, muting }, at, accountHandle(row));
      if (entry) updates.set(userId, entry);
      for (const child of Object.values(row)) if (child && typeof child === "object") stack.push(child);
    }
    if (updates.size) port?.postMessage({ viewerId: id, relationships: [...updates.values()] });
  }

  function writeTarget(body) {
    let read = () => undefined;
    try {
      if (body instanceof URLSearchParams || typeof body === "string" && !body.startsWith("{")) {
        const params = new URLSearchParams(body);
        read = key => params.get(key);
      } else if (typeof body === "string") {
        const json = JSON.parse(body);
        read = key => json.variables?.[key] ?? json[key];
      }
    } catch {
      // The body is not a shape we read.
    }
    const id = String(read("user_id") ?? read("userId") ?? "");
    return idPattern.test(id) ? id : null;
  }

  function watchWrite(request, body, done) {
    writes += 1;
    let counted = true;
    const release = () => {
      if (!counted) return;
      counted = false;
      writes -= 1;
    };
    setTimeout(release, writeWait);
    done.then(ok => {
      release();
      const id = viewerId();
      const target = ok && id && writeTarget(body);
      if (!target) return;
      syncViewer(id);
      const entry = update(target, request.effect, Date.now());
      if (entry) port?.postMessage({ viewerId: id, relationships: [entry] });
    });
  }

  function watchRead(request, startedAt, data) {
    const id = viewerId();
    if (!id || !request.graphql || !readPattern.test(request.graphql[2])) return;
    data.then(json => collect(json?.data, id, startedAt));
  }

  window.fetch = function (input, options) {
    const request = apiRequest(input instanceof Request ? input.url : input, options?.method ?? input?.method);
    const startedAt = Date.now();
    const response = nativeFetch(input, options);
    if (!request) return response;
    try {
      const headers = new Headers(options?.headers ?? (input instanceof Request ? input.headers : undefined));
      const header = headers.get("authorization");
      capture(request, header);
      if (request.effect) {
        watchWrite(request, options?.body, response.then(result => result.ok, () => false));
      } else if (header) {
        watchRead(request, startedAt, response.then(result => result.ok ? result.clone().json() : null).catch(() => null));
      }
    } catch {
      // X handles errors from its own request.
    }
    return response;
  };

  XMLHttpRequest.prototype.open = function (method, url, ...args) {
    const result = xhrOpen.call(this, method, url, ...args);
    xhrRequests.set(this, apiRequest(url, method));
    return result;
  };

  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    const result = xhrHeader.call(this, name, value);
    const request = xhrRequests.get(this);
    if (request && String(name).toLowerCase() === "authorization") {
      request.authorized = true;
      capture(request, value);
    }
    return result;
  };

  XMLHttpRequest.prototype.send = function (...args) {
    const request = xhrRequests.get(this);
    if (!request || !(request.effect || request.authorized)) return xhrSend.apply(this, args);
    const startedAt = Date.now();
    const done = new Promise(resolve => this.addEventListener("loadend", resolve, { once: true }));
    const ok = () => this.status >= 200 && this.status < 300;
    if (request.effect) {
      watchWrite(request, args[0], done.then(ok));
    } else {
      watchRead(request, startedAt, done.then(() => ok()
        ? this.responseType === "json" ? this.response : JSON.parse(this.responseText) : null).catch(() => null));
    }
    return xhrSend.apply(this, args);
  };

  async function assetText(path, parent, signal) {
    const url = new URL(path, parent);
    if (!assetPattern.test(url.href)) return "";
    try {
      const response = await nativeFetch(url, { credentials: "omit", redirect: "error", signal });
      return response.ok ? await response.text() : "";
    } catch {
      return "";
    }
  }

  function readOperation(source, name) {
    const operation = /params:\s*\{\s*id:\s*["'`]([\w-]+)["'`]\s*,\s*metadata:\s*\{\s*\}\s*,\s*name:\s*["'`](\w+)["'`][^}]*\}/g;
    for (const [declaration, id, operationName] of source.matchAll(operation)) {
      if (operationName !== name) continue;
      const names = declaration.match(/__relay_internal__pv__\w+/g) ?? [];
      return { id, variables: Object.fromEntries(names.map(key => [key, providerValues[key] ?? false])) };
    }
    return null;
  }

  async function discover() {
    const entry = [...Array.from(document.scripts, script => script.src),
      ...performance.getEntriesByType("resource").map(resource => resource.name)]
      .find(url => assetPattern.test(url) && entryPattern.test(url));
    if (!entry) return null;

    const signal = AbortSignal.timeout(7_000);
    const source = await assetText(entry, location.href, signal);
    const registry = [...source.matchAll(/["'`](\.\/assets\/startup-dynamic-[\w.~\-]+\.js)["'`]/g)][0]?.[1];
    if (!registry) return null;
    const routes = await assetText(registry, entry, signal);
    const route = routes.match(/["'`]\/\$username\/about["'`]/);
    if (!route) return null;
    const imports = [...routes.slice(Math.max(0, route.index - 600), route.index)
      .matchAll(/\bimport\(\s*["'`](\.\/[\w.~\-]+\.js)["'`]\s*\)/g)].slice(-2).reverse();
    for (const [, path] of imports) {
      const query = readOperation(await assetText(path, new URL(registry, entry), signal), "AboutAccountQuery");
      if (query) return query;
    }
    return null;
  }

  async function queryFor(staleId) {
    if (observedQuery && observedQuery.id !== staleId) return observedQuery;
    if (foundQuery && foundQuery.id !== staleId && foundQuery.at + cacheAge > Date.now()) return foundQuery;
    if (discoveries >= maxDiscoveries) return null;
    discoveries += 1;
    const query = await discover();
    foundQuery = query && { ...query, at: Date.now() };
    return foundQuery;
  }

  async function requestX(url, csrf, body) {
    const headers = {
      authorization,
      "x-csrf-token": csrf,
      "x-twitter-active-user": "yes",
      "x-twitter-auth-type": "OAuth2Session",
      "x-twitter-client-language": document.documentElement.lang || "en"
    };
    if (body) headers["content-type"] = "application/x-www-form-urlencoded";
    try {
      const response = await nativeFetch(url, {
        method: body ? "POST" : "GET",
        body,
        headers,
        credentials: "include",
        redirect: "error",
        signal: AbortSignal.timeout(8_000)
      });
      const data = await response.json().catch(() => null);
      const errorCodes = (Array.isArray(data?.errors) ? data.errors : [])
        .map(error => Number(error?.code ?? error?.extensions?.code)).filter(Number.isFinite);
      const now = Date.now();
      const retry = response.headers.get("retry-after");
      const resetAt = Math.max(Number(response.headers.get("x-rate-limit-reset")) * 1000 || 0,
        /^\d+$/.test(retry ?? "") ? now + Number(retry) * 1000 : 0);
      return {
        ok: response.ok && data !== null && !data.errors?.length,
        status: response.status,
        data,
        errorCodes,
        resetAt,
        limited: response.headers.get("x-rate-limit-remaining")?.trim() === "0"
      };
    } catch {
      return { ok: false, networkError: true };
    }
  }

  async function aboutAccount(handle, csrf, id, staleId) {
    const query = await queryFor(staleId);
    if (!query) return { queryUnavailable: true };
    if (viewerId() !== id || csrf !== cookie("ct0")) return { sessionChanged: true };
    const url = new URL(apiBase + "/graphql/" + query.id + "/AboutAccountQuery");
    url.searchParams.set("variables", JSON.stringify({ screenName: handle, ...query.variables }));
    const startedAt = Date.now();
    const { data, ...result } = await requestX(url, csrf);
    if (viewerId() !== id) return { sessionChanged: true };
    if (result.ok) collect(data?.data, id, startedAt);
    const found = data?.data?.user_result_by_screen_name?.result ?? data?.data?.user?.result;
    const user = found?.user ?? found;
    const country = user?.about_profile?.account_based_in;
    return { ...result, queryId: query.id, data: {
      country: typeof country === "string" ? country.trim() : "",
      userId: accountId(user),
      unavailable: user?.__typename === "UserUnavailable"
    } };
  }

  async function run({ operation, viewerId: id, handle, targetId, staleId }) {
    const csrf = cookie("ct0");
    if (!csrf || viewerId() !== id) return { sessionChanged: true };
    if (!authorization) return { waiting: true, waitingForX: true };
    syncViewer(id);

    if (operation === "about" && handlePattern.test(handle ?? "")) {
      return aboutAccount(handle, csrf, id, staleId);
    }

    if ((operation === "mute" || operation === "unmute") && idPattern.test(targetId ?? "") && id !== targetId) {
      const state = relations.get(targetId);
      if (operation === "mute" && (writes || state?.handle !== handle || state.following !== false ||
          state.muting !== false)) return { waiting: true };
      const action = operation === "mute" ? "create" : "destroy";
      const { data, ...result } = await requestX(apiBase + "/1.1/mutes/users/" + action + ".json",
        csrf, new URLSearchParams({ user_id: targetId }));
      return { ...result, data: { targetId: data?.id_str } };
    }
    return { waiting: true };
  }

  window.addEventListener("message", event => {
    if (event.source !== window || event.origin !== location.origin || event.data !== "country-mute:connect" ||
        event.ports.length !== 1) return;
    event.stopImmediatePropagation();
    port?.close();
    const [connection] = event.ports;
    port = connection;
    connection.onmessage = async ({ data: { id, ...request } }) => {
      const result = await run(request).catch(() => ({ networkError: true }));
      connection.postMessage({ id, result });
    };
    connection.postMessage({ ready: true, viewerId: relationViewer, relationships: [...relations.values()] });
  }, true);

  document.dispatchEvent(new CustomEvent("country-mute:ready"));
})();
