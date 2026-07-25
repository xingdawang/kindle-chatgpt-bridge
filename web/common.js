(function () {
  "use strict";

  function readSetting(key, fallback) {
    try {
      return localStorage.getItem(key) || fallback;
    } catch (_error) {
      return fallback;
    }
  }

  function applyDisplaySettings() {
    document.documentElement.style.setProperty(
      "--reader-font-size",
      readSetting("reader-font-size", "20") + "px"
    );
    document.documentElement.style.setProperty(
      "--reader-line-height",
      readSetting("reader-line-height", "1.55")
    );
  }

  function updateClock() {
    var now = new Date();
    var hours = String(now.getHours()).padStart(2, "0");
    var minutes = String(now.getMinutes()).padStart(2, "0");
    var clocks = document.querySelectorAll("[data-clock]");
    for (var i = 0; i < clocks.length; i += 1) {
      clocks[i].textContent = hours + ":" + minutes;
    }
  }

  function setMenu(open) {
    var menu = document.querySelector("[data-side-menu]");
    var backdrop = document.querySelector("[data-menu-backdrop]");
    if (!menu || !backdrop) {
      return;
    }
    menu.className = open ? "side-menu" : "side-menu hidden";
    backdrop.className = open ? "menu-backdrop" : "menu-backdrop hidden";
    document.body.className = open ? "menu-open" : "";
  }

  function setBridgeAvailability(available) {
    var links = document.querySelectorAll("[data-bridge-menu-link]");
    for (var i = 0; i < links.length; i += 1) {
      links[i].setAttribute("aria-disabled", available ? "false" : "true");
    }
  }

  function emitForceSyncEvent(name, detail) {
    var event = document.createEvent("CustomEvent");
    event.initCustomEvent(name, false, false, detail || {});
    document.dispatchEvent(event);
  }

  function forceSyncCommandType() {
    if (document.body.getAttribute("data-page") === "recents") {
      return "force_sync_recents";
    }
    var params = new URLSearchParams(location.search);
    return params.get("view") === "bridge"
      ? "force_sync_bridge"
      : "force_sync_current";
  }

  function setForceSyncBusy(busy) {
    var button = document.querySelector("[data-menu-force-sync]");
    var label = document.querySelector("[data-force-sync-label]");
    if (!button || !label) {
      return;
    }
    button.disabled = Boolean(busy);
    label.textContent = busy ? "↻　正在强制同步…" : "↻　强制同步";
  }

  function fetchCommand(url, options) {
    return fetch(url, options || { cache: "no-store" }).then(function (response) {
      if (!response.ok) {
        throw new Error("HTTP " + response.status);
      }
      return response.json();
    });
  }

  function monitorForceSync(commandId, startedAt) {
    if (Date.now() - startedAt > 65000) {
      setForceSyncBusy(false);
      emitForceSyncEvent("kindle:force-sync-failed", {
        error: "等待强制同步结果超时，请稍后重试。"
      });
      return;
    }
    fetchCommand("/api/commands/" + encodeURIComponent(commandId), { cache: "no-store" })
      .then(function (result) {
        var command = result.command;
        if (command.status === "succeeded") {
          setForceSyncBusy(false);
          emitForceSyncEvent("kindle:force-sync-succeeded", { command: command });
          return;
        }
        if (command.status === "failed" || command.status === "superseded") {
          setForceSyncBusy(false);
          emitForceSyncEvent("kindle:force-sync-failed", {
            error: command.error || "强制同步未能完成。"
          });
          return;
        }
        setTimeout(function () { monitorForceSync(commandId, startedAt); }, 1000);
      })
      .catch(function () {
        setTimeout(function () { monitorForceSync(commandId, startedAt); }, 2000);
      });
  }

  var toggles = document.querySelectorAll("[data-menu-toggle]");
  for (var toggleIndex = 0; toggleIndex < toggles.length; toggleIndex += 1) {
    toggles[toggleIndex].addEventListener("click", function () { setMenu(true); });
  }
  var closes = document.querySelectorAll("[data-menu-close],[data-menu-backdrop]");
  for (var closeIndex = 0; closeIndex < closes.length; closeIndex += 1) {
    closes[closeIndex].addEventListener("click", function () { setMenu(false); });
  }
  var forceSync = document.querySelector("[data-menu-force-sync]");
  if (forceSync) {
    forceSync.addEventListener("click", function () {
      if (forceSync.disabled) {
        return;
      }
      setMenu(false);
      setForceSyncBusy(true);
      emitForceSyncEvent("kindle:force-sync-started");
      fetchCommand("/api/commands", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: forceSyncCommandType() })
      }).then(function (result) {
        monitorForceSync(result.command.command_id, Date.now());
      }).catch(function () {
        setForceSyncBusy(false);
        emitForceSyncEvent("kindle:force-sync-failed", {
          error: "无法向 Mac 服务发送强制同步请求。"
        });
      });
    });
  }

  applyDisplaySettings();
  updateClock();
  setInterval(updateClock, 30000);

  window.KindleUI = {
    readSetting: readSetting,
    applyDisplaySettings: applyDisplaySettings,
    setBridgeAvailability: setBridgeAvailability,
    setForceSyncBusy: setForceSyncBusy
  };
}());
