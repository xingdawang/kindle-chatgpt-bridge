(function () {
  "use strict";

  var list = document.getElementById("recents-list");
  var status = document.getElementById("recents-status");
  var count = document.getElementById("recent-count");
  var loadInFlight = false;
  var lastLoadAt = 0;

  function fetchJSON(url, options) {
    return fetch(url, options || { cache: "no-store" }).then(function (response) {
      if (!response.ok) {
        throw new Error("HTTP " + response.status);
      }
      return response.json();
    });
  }

  function postJSON(url, value) {
    return fetchJSON(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(value)
    });
  }

  function badge(text) {
    var element = document.createElement("span");
    element.className = "recent-badge";
    element.textContent = text;
    return element;
  }

  function openRecent(item, button) {
    button.disabled = true;
    button.textContent = "正在打开…";
    postJSON("/api/commands", {
      type: "open_conversation",
      recent_id: item.recent_id
    }).then(function (result) {
      location.href = "/?view=bridge&command=" + encodeURIComponent(result.command.command_id);
    }).catch(function () {
      button.disabled = false;
      button.textContent = item.title;
      status.textContent = "无法向 Mac 发送打开请求。";
    });
  }

  function render(items, notice) {
    list.textContent = "";
    if (!items.length) {
      count.textContent = "0";
      status.textContent = (notice ? notice + "；" : "") +
        "尚未找到历史对话。请在 Chrome 中展开 ChatGPT 侧栏，然后点击刷新。";
      return;
    }
    count.textContent = "共 " + items.length + " 条";
    status.textContent = (notice ? notice + "；" : "") +
      "点击一项后，将在 Mac 的 Bridge 标签页中打开";
    for (var i = 0; i < items.length; i += 1) {
      (function (item) {
        var row = document.createElement("li");
        row.className = "recent-item";
        var button = document.createElement("button");
        button.type = "button";
        button.className = "recent-title";
        button.textContent = item.title;
        button.addEventListener("click", function () {
          openRecent(item, button);
        });
        row.appendChild(button);
        var badges = document.createElement("span");
        badges.className = "recent-badges";
        if (item.pinned) {
          var pinnedBadge = badge("◆ 置顶");
          pinnedBadge.className += " recent-badge-pinned";
          badges.appendChild(pinnedBadge);
        }
        if (item.is_current) {
          badges.appendChild(badge("Mac 当前"));
        }
        if (item.is_bridge) {
          badges.appendChild(badge("Kindle 续读"));
        }
        if (badges.children.length) {
          row.appendChild(badges);
        }
        list.appendChild(row);
      }(items[i]));
    }
  }

  function load(force, notice) {
    var now = Date.now();
    if (loadInFlight || (!force && now - lastLoadAt < 500)) {
      return;
    }
    loadInFlight = true;
    lastLoadAt = now;
    status.textContent = "正在加载…";
    fetchJSON("/api/recents", { cache: "no-store" })
      .then(function (result) {
        loadInFlight = false;
        window.KindleUI.setBridgeAvailability(Boolean(result.bridge_available));
        render(result.items || [], notice || "");
      })
      .catch(function () {
        loadInFlight = false;
        status.textContent = "Mac 服务暂不可用。";
      });
  }

  document.getElementById("refresh-recents").addEventListener("click", function () {
    status.textContent = "已请求刷新…";
    postJSON("/api/commands", { type: "refresh_recents" })
      .then(function () {
        setTimeout(function () { load(true); }, 1200);
      })
      .catch(function () {
        status.textContent = "无法请求刷新。";
      });
  });
  document.addEventListener("kindle:force-sync-started", function () {
    status.textContent = "正在重新加载 Chrome ChatGPT 网页…";
  });
  document.addEventListener("kindle:force-sync-succeeded", function () {
    load(true, "强制同步完成");
  });
  document.addEventListener("kindle:force-sync-failed", function (event) {
    status.textContent = event.detail.error || "强制同步未能完成。";
  });
  document.getElementById("top").addEventListener("click", function () {
    window.scrollTo(0, 0);
  });

  window.addEventListener("pageshow", function () { load(false); });
  load(false);
}());
