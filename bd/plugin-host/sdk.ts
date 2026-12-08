/**
 * Zero-dependency browser SDK served at `/api/bd-plugins/sdk.js`. A full-trust plugin page includes
 * it to subscribe to events and send commands over `postMessage`. Pages written for version 1 load
 * it from the old address and call it by its old name; both still work.
 */
export const BD_PLUGIN_SDK_SOURCE = `(function () {
  var VERSION = 1;
  var listeners = new Map();
  var pending = new Map();
  var nextId = 1;
  var params = new URLSearchParams(window.location.search);
  var pluginId = params.get("bd_plugin_id") || params.get("m3_plugin_id") || "unknown";

  function notify(set, data) {
    if (!set) return;
    set.forEach(function (fn) {
      try { fn(data.payload, data); } catch (err) { console.error("[BDPlugin]", err); }
    });
  }

  window.addEventListener("message", function (event) {
    var data = event.data;
    if (!data || data.version !== VERSION) return;
    if (data.type === "bd:event") {
      notify(listeners.get(data.event), data);
      notify(listeners.get("*"), data);
    } else if (data.type === "bd:response" && pending.has(data.id)) {
      var entry = pending.get(data.id);
      pending.delete(data.id);
      if (data.ok) entry.resolve(data.result);
      else entry.reject(new Error(data.error || "Command failed"));
    }
  });

  function sendCommand(command, payload) {
    return new Promise(function (resolve, reject) {
      var id = "cmd_" + (nextId++);
      pending.set(id, { resolve: resolve, reject: reject });
      window.parent.postMessage(
        {
          version: VERSION,
          type: "bd:command",
          id: id,
          pluginId: pluginId,
          command: command,
          payload: payload || {},
        },
        "*"
      );
      setTimeout(function () {
        if (pending.has(id)) {
          pending.delete(id);
          reject(new Error("Bridge command timed out: " + command));
        }
      }, 15000);
    });
  }

  window.BDPlugin = {
    version: VERSION,
    pluginId: pluginId,
    on: function (eventName, handler) {
      if (!listeners.has(eventName)) listeners.set(eventName, new Set());
      listeners.get(eventName).add(handler);
      return function () {
        var set = listeners.get(eventName);
        if (set) set.delete(handler);
      };
    },
    command: sendCommand,
    toast: function (title, description) {
      return sendCommand("toast:show", { title: title, description: description });
    },
    createThread: function (options) {
      return sendCommand("thread:create", options || {});
    },
    injectPrompt: function (text) {
      return sendCommand("prompt:inject", { text: text });
    },
    openFile: function (path) {
      return sendCommand("file:open", { path: path });
    },
    ready: function () {
      return sendCommand("plugin:ready", {});
    },
  };
  window.M3Plugin = window.BDPlugin;

  sendCommand("plugin:ready", {}).catch(function () {});
})();
`;
