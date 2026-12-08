// The script embedded in every compiled panel. It is kept as text because `compile` must embed it
// without reading a file. `render.ts` drops the block between the `bd:v2` markers for `m3-v1`
// output, so a version 1 host never sees a version 2 command. No backticks or `${` in here.
export default String.raw`(function () {
  "use strict";

  var root = document.documentElement;
  var dataset = root.dataset || {};
  var compat = dataset.bdCompat === "bd" ? "bd" : "m3-v1";
  // A version 1 host knows only the m3: names.
  var wire = compat === "bd" ? "bd:" : "m3:";
  var params = new URLSearchParams(window.location.search);
  var paramId = params.get("bd_plugin_id") || params.get("m3_plugin_id");
  var pluginId = compat === "bd" ? dataset.bdPlugin || paramId || "unknown" : paramId || "unknown";

  var status = document.querySelector(".bd-status");
  var statusTimer = 0;
  function say(message) {
    if (!status) return;
    status.textContent = message;
    clearTimeout(statusTimer);
    statusTimer = setTimeout(function () { status.textContent = ""; }, 3000);
  }

  // A host that injected an SDK owns the channel; otherwise this is the client (bridge version 1).
  var sdk = window.BDPlugin || window.M3Plugin;
  var useSdk = !!sdk && typeof sdk.command === "function";
  var pending = new Map();
  var nextId = 1;
  function command(name, payload) {
    if (useSdk) return sdk.command(name, payload);
    return new Promise(function (resolve, reject) {
      var id = "bd_" + nextId++;
      var timer = setTimeout(function () {
        pending.delete(id);
        reject(new Error("Bridge command timed out: " + name));
      }, 15000);
      pending.set(id, { resolve: resolve, reject: reject, timer: timer });
      window.parent.postMessage(
        { version: 1, type: wire + "command", id: id, pluginId: pluginId, command: name, payload: payload || {} },
        "*"
      );
    });
  }
  if (!useSdk) {
    window.addEventListener("message", function (event) {
      var data = event.data;
      if (!data || data.version !== 1 || data.type !== wire + "response") return;
      var entry = pending.get(data.id);
      if (!entry) return;
      pending.delete(data.id);
      clearTimeout(entry.timer);
      if (data.ok) entry.resolve(data.result);
      else entry.reject(new Error(data.error || "Command failed"));
    });
  }

  var host = { v2: false, canStore: false };
  var v2 = null;
  /* bd:v2:start */
  v2 = {
    get: function (key) { return command("storage:get", { key: key }); },
    set: function (key, value) { return command("storage:set", { key: key, value: value }); },
    theme: function () { return command("theme:get", {}); },
    context: function () { return command("context:get", {}); }
  };
  /* bd:v2:end */

  function refused() {
    host.canStore = false;
  }
  function ignored() {}

  function unwrap(value) {
    return value && typeof value === "object" && value.theme !== undefined ? value.theme
      : value && typeof value === "object" && value.context !== undefined ? value.context
      : value;
  }

  // A theme is "dark" | "light", { mode, variables }, or a record of CSS custom properties.
  function applyTheme(theme) {
    if (typeof theme === "string") {
      root.setAttribute("data-bd-theme", theme);
      return;
    }
    if (!theme || typeof theme !== "object") return;
    if (typeof theme.mode === "string") root.setAttribute("data-bd-theme", theme.mode);
    var vars = theme.variables && typeof theme.variables === "object" ? theme.variables : theme;
    Object.keys(vars).forEach(function (name) {
      if (name.indexOf("--") === 0) root.style.setProperty(name, String(vars[name]));
    });
  }

  // Context is { projectId, threadId, projectName?, threadTitle? }: ids for scripts, names for people.
  function applyContext(context) {
    if (!context || typeof context !== "object") return;
    if (context.projectId) root.setAttribute("data-bd-project", String(context.projectId));
    if (context.threadId) root.setAttribute("data-bd-thread", String(context.threadId));
    var line = document.querySelector(".bd-context");
    if (!line) return;
    var parts = [];
    if (context.projectName) parts.push("Project: " + context.projectName);
    if (context.threadTitle) parts.push("Thread: " + context.threadTitle);
    if (parts.length === 0) return;
    line.textContent = parts.join(" \u00b7 ");
    line.hidden = false;
  }

  // Checkbox state: local first so it is instant, then the host's per-plugin storage when granted.
  var memory = Object.create(null);
  function readLocal(key) {
    try {
      var stored = window.localStorage.getItem(key);
      return stored === null ? memory[key] : stored;
    } catch (error) {
      return memory[key];
    }
  }
  function writeLocal(key, value) {
    memory[key] = value;
    try {
      window.localStorage.setItem(key, value);
    } catch (error) {
      // Opaque origin: memory keeps the state for this load only.
    }
  }

  var tasks = document.querySelectorAll("input[type=checkbox][data-bd-task]");
  function keyOf(input) {
    return pluginId + ":task:" + input.getAttribute("data-bd-task");
  }
  tasks.forEach(function (input) {
    var stored = readLocal(keyOf(input));
    if (stored !== undefined && stored !== null) input.checked = stored === "1";
    input.addEventListener("change", function () {
      var value = input.checked ? "1" : "0";
      writeLocal(keyOf(input), value);
      if (host.canStore && v2) v2.set(keyOf(input), value).catch(refused);
    });
  });
  function loadRemoteTasks() {
    tasks.forEach(function (input) {
      v2.get(keyOf(input)).then(function (value) {
        if (value === undefined || value === null) return;
        input.checked = value === true || value === 1 || value === "1";
      }, refused);
    });
  }

  command("plugin:ready", {}).then(function (result) {
    result = result && typeof result === "object" ? result : {};
    var permissions = Array.isArray(result.permissions) ? result.permissions : [];
    var apiVersion = typeof result.apiVersion === "number" ? result.apiVersion : 1;
    host.v2 = apiVersion >= 2;
    host.canStore = host.v2 && permissions.indexOf("storage") !== -1;
    if (host.v2 && v2) {
      if (result.theme === undefined) v2.theme().then(function (value) { applyTheme(unwrap(value)); }, ignored);
      if (result.context === undefined) v2.context().then(function (value) { applyContext(unwrap(value)); }, ignored);
    }
    applyTheme(result.theme);
    applyContext(result.context);
    if (host.canStore && v2) loadRemoteTasks();
  }, ignored);

  function legacyCopy(text) {
    var area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.className = "bd-copy-area";
    document.body.appendChild(area);
    area.select();
    var ok = document.execCommand("copy");
    document.body.removeChild(area);
    if (!ok) throw new Error("Copy failed");
  }
  function copy(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).catch(function () { legacyCopy(text); });
    }
    return new Promise(function (resolve) { legacyCopy(text); resolve(); });
  }

  document.addEventListener("click", function (event) {
    var target = event.target;
    var button = target.closest ? target.closest("[data-bd-action]") : null;
    if (!button) return;
    var action = button.getAttribute("data-bd-action");
    var text = button.getAttribute("data-bd-text") || "";
    var request = null;
    if (action === "prompt") {
      request = command("prompt:inject", { text: text });
    } else if (action === "thread") {
      var payload = { text: text };
      var provider = button.getAttribute("data-bd-provider");
      var mode = button.getAttribute("data-bd-mode");
      if (provider) payload.provider = provider;
      if (mode) payload.mode = mode;
      request = command("thread:create", payload);
    } else if (action === "file") {
      request = command("file:open", { path: button.getAttribute("data-bd-path") || "" });
    } else if (action === "copy") {
      request = copy(text).then(function () { say("Copied"); });
    }
    if (request) request.catch(function (error) {
      say(error && error.message ? error.message : "The host refused the request");
    });
    event.preventDefault();
  });
})();
`;
