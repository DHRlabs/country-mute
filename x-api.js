(() => {
  const nativeFetch = window.fetch.bind(window);
  const xhrOpen = XMLHttpRequest.prototype.open;
  const xhrHeader = XMLHttpRequest.prototype.setRequestHeader;
  const xhrSend = XMLHttpRequest.prototype.send;
  const xhrRequests = new WeakMap();
  const listen = document.addEventListener.bind(document);
  const newId = crypto.randomUUID.bind(crypto);
  const handlePattern = /^[a-z0-9_]{1,15}$/i;
  const idPattern = /^\d+$/;
  const cursorPattern = /^-?\d+$/;
  const xWebAssetPattern = /^https:\/\/abs\.twimg\.com\/x-web\/x-web\/(?:assets\/)?[\w.~\-]+\.js$/;
  const assetPattern = /^https:\/\/abs\.twimg\.com\/(?:x-web\/x-web\/(?:assets\/)?|responsive-web\/client-web\/)[\w.~\-]+\.js$/;
  const entryPattern = /\/entry-client(?:-[\w.~\-]+)?\.js$/;
  const providerValues = {
    __relay_internal__pv__xclientsfeaturesappviewerisloggedinrelayprovider: true,
    __relay_internal__pv__xclientsfeaturesappviewercansendmoneyrelayprovider: false
  };
  let observedQuery;
  let foundQuery;
  let apiBase;
  let authorization;
  let port;
  let requestSeq = 0;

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

  // Only X's own API hosts count: x.com/i/api or api.x.com.
  function apiRequest(input) {
    try {
      const url = new URL(input, location.href);
      const prefix = url.origin === "https://x.com" ? "/i/api" : url.origin === "https://api.x.com" ? "" : null;
      if (prefix === null || !url.pathname.startsWith(prefix + "/")) return null;
      const path = url.pathname.slice(prefix.length);
      const graphql = path.match(/^\/graphql\/([\w-]+)\/(\w+)$/);
      if (!graphql && !/^\/1\.1\/(?:mutes|friendships|friends|account|help)\//.test(path)) return null;
      return { url, graphql, base: url.origin + prefix };
    } catch {
      return null;
    }
  }

  function saveObservedAbout(id, rawVariables) {
    if (!rawVariables || typeof rawVariables !== "object") return;
    const { screenName, ...variables } = rawVariables;
    observedQuery = { id, variables };
  }

  function captureAboutBody(id, body) {
    if (typeof body !== "string") return;
    try {
      saveObservedAbout(id, JSON.parse(body)?.variables);
    } catch {
      // The page sent variables in another shape.
    }
  }

  function capture(request, header, body, input) {
    if (typeof header !== "string" || !/^Bearer\s+\S+$/i.test(header)) return;
    if (!authorization) port?.postMessage({ authorized: true });
    authorization = header;
    apiBase = request.base;
    if (request.graphql?.[2] !== "AboutAccountQuery") return;
    const raw = request.url.searchParams.get("variables");
    if (raw) {
      try {
        saveObservedAbout(request.graphql[1], JSON.parse(raw));
      } catch {
        // The page sent variables in another shape.
      }
      return;
    }
    if (typeof body === "string") captureAboutBody(request.graphql[1], body);
    else if (input instanceof Request) input.clone().text().then(text => captureAboutBody(request.graphql[1], text)).catch(() => {});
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

  function finishIdentity(seq, data) {
    const users = new Map();
    const stack = [data];
    while (stack.length) {
      const row = stack.pop();
      if (!row || typeof row !== "object") continue;
      const userId = accountId(row);
      const handle = accountHandle(row);
      if (userId && handle) users.set(userId, { id: userId, handle });
      for (const child of Object.values(row)) if (child && typeof child === "object") stack.push(child);
    }
    if (users.size) port?.postMessage({ seq, users: [...users.values()] });
  }

  window.fetch = function (input, options) {
    let seq;
    try {
      const request = apiRequest(input instanceof Request ? input.url : input);
      if (request) {
        const header = new Headers(options?.headers ?? (input instanceof Request ? input.headers : undefined)).get("authorization");
        if (header && request.graphql) seq = ++requestSeq;
        capture(request, header, options?.body, input);
      }
    } catch {
      // X handles errors from its own request.
    }
    const response = nativeFetch(input, options);
    if (seq) {
      response.then(result => result.ok ? result.clone().json() : null)
        .then(json => finishIdentity(seq, json?.data), () => {});
    }
    return response;
  };

  XMLHttpRequest.prototype.open = function (method, url, ...args) {
    const result = xhrOpen.call(this, method, url, ...args);
    xhrRequests.set(this, apiRequest(url));
    return result;
  };

  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    const result = xhrHeader.call(this, name, value);
    const request = xhrRequests.get(this);
    if (request && String(name).toLowerCase() === "authorization") {
      request.authHeader = value;
      capture(request, value);
    }
    return result;
  };

  XMLHttpRequest.prototype.send = function (...args) {
    const request = xhrRequests.get(this);
    if (!request?.authHeader) return xhrSend.apply(this, args);
    if (typeof args[0] === "string") capture(request, request.authHeader, args[0]);
    if (!request.graphql) return xhrSend.apply(this, args);
    const seq = ++requestSeq;
    this.addEventListener("loadend", () => {
      let data;
      try {
        if (this.status >= 200 && this.status < 300) {
          data = (this.responseType === "json" ? this.response : JSON.parse(this.responseText))?.data;
        }
      } catch {
        // Some X responses have no JSON body.
      }
      finishIdentity(seq, data);
    }, { once: true });
    return xhrSend.apply(this, args);
  };

  function rateInfo(response) {
    const now = Date.now();
    const reset = Number(response.headers.get("x-rate-limit-reset")) * 1000;
    const retry = response.headers.get("retry-after");
    const futureReset = Number.isFinite(reset) && reset > now;
    return {
      resetAt: futureReset ? reset : /^\d+$/.test(retry ?? "") ? now + Number(retry) * 1000 : 0,
      rateExhausted: response.status === 200 && futureReset && /^0+$/.test(response.headers.get("x-rate-limit-remaining")?.trim() ?? "")
    };
  }

  function validAsset(path, parent) {
    try {
      const url = new URL(path, parent);
      return assetPattern.test(url.href) ? url : null;
    } catch {
      return null;
    }
  }

  // A script fetch that fails throws its own status so the worker can classify it.
  async function scriptText(path, parent, signal) {
    const url = validAsset(path, parent);
    if (!url) throw { queryUnavailable: true };
    try {
      const response = await nativeFetch(url, { credentials: "omit", redirect: "error", signal });
      const text = await response.text();
      const rate = rateInfo(response);
      if (!response.ok || rate.rateExhausted) throw { script: true, status: response.status, ...rate };
      return text;
    } catch (failure) {
      throw failure?.script ? failure : { script: true, networkError: true };
    }
  }

  function readAboutOperation(source) {
    const match = source.match(
      /params:\s*\{\s*id:\s*["'`]([\w-]+)["'`]\s*,\s*metadata:\s*\{\s*\}\s*,\s*name:\s*["'`]AboutAccountQuery["'`][^}]*\}/
    );
    if (!match) return null;
    const names = match[0].match(/__relay_internal__pv__\w+/g) ?? [];
    const variables = {};
    for (const key of names) {
      if (Object.hasOwn(providerValues, key)) variables[key] = providerValues[key];
      else if (observedQuery && Object.hasOwn(observedQuery.variables, key)) variables[key] = observedQuery.variables[key];
      else return null;
    }
    return { id: match[1], variables };
  }

  function findResponsiveBase() {
    const basePattern = /https:\/\/abs\.twimg\.com\/responsive-web\/client-web\//;
    for (const url of [
      ...Array.from(document.scripts, script => script.src),
      ...performance.getEntriesByType("resource").map(resource => resource.name)
    ]) {
      const match = url.match(basePattern);
      if (match) return match[0];
    }
    for (const script of document.scripts) {
      if (script.src || !script.textContent) continue;
      const match = script.textContent.match(basePattern);
      if (match) return match[0];
    }
    return null;
  }

  // Extracts paired name-map, hash-map, and filename suffix from each webpack chunk-URL builder.
  function parseChunkMaps(text) {
    const builders = [];
    const joiner = /\}\)?\[(\w+)\]\s*\|\|\s*\1\s*\)\s*\+\s*["'`]\.["'`]\s*\+\s*\(?\{/g;
    for (const join of text.matchAll(joiner)) {
      const nameStart = text.lastIndexOf("{", join.index);
      if (nameStart < 0) continue;
      const hashStart = join.index + join[0].length;
      const hashEnd = text.indexOf("}", hashStart);
      if (hashEnd < 0) continue;
      const suffixMatch = text.slice(hashEnd + 1, hashEnd + 48)
        .match(/^\s*\)?\[(\w+)\]\s*\+\s*["'`]([\w.-]{0,16}\.js)["'`]/);
      if (!suffixMatch || suffixMatch[1] !== join[1]) continue;
      builders.push({
        names: text.slice(nameStart + 1, join.index),
        hashes: text.slice(hashStart, hashEnd),
        suffix: suffixMatch[2]
      });
    }
    return builders;
  }

  // Reads X's inline webpack chunk map for responsive-web/client-web About chunks.
  async function discoverResponsive(signal, rejectedSet) {
    const base = findResponsiveBase();
    if (!base) return null;
    for (const script of document.scripts) {
      if (script.src || !script.textContent) continue;
      for (const { names, hashes, suffix } of parseChunkMaps(script.textContent)) {
        const candidates = [...names.matchAll(/(?:^|,)(\d+):(["'`])([^"'`,]+)\2/g)]
          .filter(([, , , name]) => name.includes("AboutAccount") || name.includes("UserAbout"))
          .sort((a, b) => Number(b[3].includes("AboutAccount")) - Number(a[3].includes("AboutAccount")));
        if (!candidates.length) continue;
        const hashMap = new Map(
          [...hashes.matchAll(/(?:^|,)(\d+):(["'`])([a-f0-9]{6,})\2/g)].map(([, id, , hash]) => [id, hash])
        );
        for (const [, chunkId, , chunkName] of candidates) {
          const hash = hashMap.get(chunkId);
          if (!hash) continue;
          const chunkUrl = validAsset(chunkName + "." + hash + suffix, base);
          if (!chunkUrl) continue;
          const query = readAboutOperation(await scriptText(chunkUrl.href, base, signal));
          if (query && !rejectedSet.has(query.id)) return query;
        }
      }
    }
    return null;
  }

  // Follows either X's x-web route registry or responsive-web webpack chunk map.
  async function discover(rejected) {
    const rejectedSet = new Set(rejected);
    const signal = AbortSignal.timeout(7_000);
    const entry = [...Array.from(document.scripts, script => script.src),
      ...performance.getEntriesByType("resource").map(resource => resource.name)]
      .find(url => xWebAssetPattern.test(url) && entryPattern.test(url));
    if (entry) {
      const source = await scriptText(entry, location.href, signal);
      const registry = source.match(/["'`](\.\/assets\/startup-dynamic-[\w.~\-]+\.js)["'`]/)?.[1];
      const registryUrl = registry && validAsset(registry, entry);
      if (registryUrl) {
        const routes = await scriptText(registryUrl.href, entry, signal);
        const route = routes.match(/["'`]\/\$username\/about["'`]/);
        if (route) {
          const imports = [...routes.slice(Math.max(0, route.index - 600), route.index)
            .matchAll(/\bimport\(\s*["'`](\.\/[\w.~\-]+\.js)["'`]\s*\)/g)].slice(-2).reverse();
          for (const [, path] of imports) {
            const chunkUrl = validAsset(path, registryUrl);
            if (!chunkUrl) continue;
            const query = readAboutOperation(await scriptText(chunkUrl.href, registryUrl, signal));
            if (query && !rejectedSet.has(query.id)) return query;
          }
        }
      }
    }
    const responsive = await discoverResponsive(signal, rejectedSet);
    if (responsive) return responsive;
    throw { queryUnavailable: true };
  }

  // The page's own query comes first, then the discovered one; rejected ids are never reused.
  async function queryFor(rejected) {
    for (const query of [observedQuery, foundQuery]) if (query && !rejected.includes(query.id)) return query;
    foundQuery = await discover(rejected);
    return foundQuery;
  }

  async function requestX(url, csrf, body, deadline) {
    const headers = {
      authorization,
      "x-csrf-token": csrf,
      "x-twitter-active-user": "yes",
      "x-twitter-auth-type": "OAuth2Session",
      "x-twitter-client-language": document.documentElement.lang || "en"
    };
    if (body) headers["content-type"] = "application/x-www-form-urlencoded";
    let sentAt;
    try {
      const options = {
        method: body ? "POST" : "GET",
        body,
        headers,
        credentials: "include",
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(8_000)
      };
      sentAt = Date.now();
      if (deadline !== undefined && sentAt > deadline) return { skip: true };
      const response = await nativeFetch(url, options);
      const text = await response.text();
      let data = null;
      try {
        data = JSON.parse(text);
      } catch {
        // An error page has no JSON body.
      }
      const errorCodes = (Array.isArray(data?.errors) ? data.errors : [])
        .map(error => Number(error?.code ?? error?.extensions?.code)).filter(Number.isFinite);
      return {
        ok: response.ok && data !== null && !data?.errors?.length,
        status: response.status,
        data,
        errorCodes,
        invalid: response.ok && data === null ? "transient" : undefined,
        sentAt,
        ...rateInfo(response)
      };
    } catch {
      return { networkError: true, sentAt };
    }
  }

  async function aboutAccount(handle, csrf, id, rejected) {
    let query;
    try {
      query = await queryFor(rejected);
    } catch (failure) {
      return failure?.script || failure?.queryUnavailable ? failure : { networkError: true };
    }
    if (viewerId() !== id || csrf !== cookie("ct0")) return { skip: true };
    const url = new URL(apiBase + "/graphql/" + query.id + "/AboutAccountQuery");
    url.searchParams.set("variables", JSON.stringify({ screenName: handle, ...query.variables }));
    const seq = ++requestSeq;
    const { data, ...result } = await requestX(url, csrf);
    const viewerChanged = viewerId() !== id;
    const found = data?.data?.user_result_by_screen_name?.result ?? data?.data?.user?.result;
    const user = found?.user ?? found;
    const resolvedId = accountId(user);
    const resolvedHandle = accountHandle(user);
    const unavailable = user?.__typename === "UserUnavailable";
    finishIdentity(seq, result.ok && !viewerChanged ? data?.data : null);
    const country = user?.about_profile?.account_based_in;
    return { ...result, queryId: query.id, viewerChanged, data: {
      country: typeof country === "string" ? country.trim() : "",
      id: resolvedId,
      handle: resolvedHandle,
      unavailable
    } };
  }

  // One page of the signed-in account's following ids (up to 5,000 per request).
  async function followingPage(cursor, csrf, id) {
    const url = apiBase + "/1.1/friends/ids.json?user_id=" + id + "&stringify_ids=true&count=5000&cursor=" + cursor;
    const { data, ...result } = await requestX(url, csrf);
    const viewerChanged = viewerId() !== id;
    if (!result.ok) return { ...result, viewerChanged };
    const valid = Array.isArray(data?.ids) && data.ids.every(row => typeof row === "string" && idPattern.test(row)) &&
      typeof data?.next_cursor_str === "string" && cursorPattern.test(data.next_cursor_str);
    return { ...result, viewerChanged, data: valid ? { ids: data.ids, nextCursor: data.next_cursor_str } : null };
  }

  // One read of one account's relationship to the signed-in account.
  async function relationship(targetId, csrf, id, deadline) {
    const { data, ...result } = await requestX(apiBase + "/1.1/friendships/show.json?target_id=" + targetId, csrf, undefined, deadline);
    const source = data?.relationship?.source;
    const valid = source?.id_str === id && typeof source.following === "boolean" && typeof source.muting === "boolean";
    return {
      ...result,
      viewerChanged: viewerId() !== id,
      data: valid ? { id: data.relationship.target?.id_str, following: source.following, muting: source.muting } : null
    };
  }

  async function run({ operation, viewerId: id, handle, targetId, rejected, cursor, deadline }) {
    const csrf = cookie("ct0");
    if (!csrf || viewerId() !== id || !authorization || !apiBase) return { skip: true };
    if (operation === "about" && handlePattern.test(handle ?? "")) {
      return aboutAccount(handle, csrf, id, Array.isArray(rejected) ? rejected : []);
    }
    if (operation === "following" && typeof cursor === "string" && cursorPattern.test(cursor)) {
      return followingPage(cursor, csrf, id);
    }
    if (!idPattern.test(targetId ?? "") || id === targetId || !Number.isFinite(deadline)) return { skip: true };
    if (operation === "relationship") return relationship(targetId, csrf, id, deadline);
    if (operation === "mute" || operation === "unmute") {
      const action = operation === "mute" ? "create" : "destroy";
      const { data, ...result } = await requestX(apiBase + "/1.1/mutes/users/" + action + ".json",
        csrf, new URLSearchParams({ user_id: targetId }), deadline);
      return { ...result, data: { id: data?.id_str } };
    }
    return { skip: true };
  }

  async function replyTo(connection, id, request) {
    const result = await run(request).catch(() => ({ networkError: true }));
    connection.postMessage({ id, result });
  }

  // Stage writes on the port so final approval can start fetch in the same task.
  function prepareWrite(connection, id, request) {
    const remaining = request.deadline - Date.now();
    if (!Number.isFinite(remaining) || remaining < 0) {
      connection.postMessage({ id, result: { skip: true } });
      return;
    }
    const trigger = "country-mute:write:" + newId();
    const expiry = AbortSignal.timeout(remaining + 1);
    const expired = () => connection.postMessage({ id, result: { skip: true } });
    expiry.addEventListener("abort", expired, { once: true });
    listen(trigger, () => {
      expiry.removeEventListener("abort", expired);
      replyTo(connection, id, request);
    }, { once: true, signal: expiry });
    connection.postMessage({ id, trigger });
  }

  window.addEventListener("message", event => {
    if (event.source !== window || event.origin !== location.origin || event.data !== "country-mute:connect" ||
        event.ports.length !== 1) return;
    event.stopImmediatePropagation();
    port?.close();
    const [connection] = event.ports;
    port = connection;
    connection.onmessage = ({ data: { id, ...request } }) => {
      if (request.operation === "mute" || request.operation === "unmute") prepareWrite(connection, id, request);
      else replyTo(connection, id, request);
    };
    connection.postMessage({ ready: true, authorized: Boolean(authorization) });
  }, true);

  document.dispatchEvent(new CustomEvent("country-mute:ready"));
})();
