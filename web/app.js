(function () {
  "use strict";

  var params = new URLSearchParams(location.search);
  var view = params.get("view") === "bridge" ? "bridge" : "current";
  var commandId = params.get("command") || "";
  var version = -1;
  var pollTimer = null;
  var commandTimer = null;
  var pollInFlight = false;
  var commandInFlight = false;
  var lastResumeAt = 0;
  var forceSyncNoticeUntil = 0;
  var pollConfig = {
    streaming: 1000,
    idle: 7000
  };
  var currentConversationId = "";
  var renderedMessages = {};
  var firstRender = true;
  var follow = document.getElementById("follow-latest");
  var newContentButton = document.getElementById("new-content");
  var messagesRoot = document.getElementById("messages");
  var title = document.getElementById("conversation-title");
  var connectionStatus = document.getElementById("connection-status");
  var generationStatus = document.getElementById("generation-status");
  var pageUpButton = document.getElementById("page-up");
  var pageDownButton = document.getElementById("page-down");

  document.getElementById(view === "bridge" ? "bridge-link" : "current-link")
    .setAttribute("aria-current", "page");

  function followEnabled() {
    return follow.getAttribute("aria-pressed") !== "false";
  }

  function setFollow(value) {
    var enabled = value !== "off";
    follow.setAttribute("aria-pressed", enabled ? "true" : "false");
    follow.textContent = enabled ? "Follow: ON" : "Follow: OFF";
  }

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

  function nearBottom() {
    var documentHeight = Math.max(
      document.body.scrollHeight,
      document.documentElement.scrollHeight
    );
    return documentHeight - (window.pageYOffset + window.innerHeight) < 180;
  }

  function latest() {
    window.scrollTo(0, Math.max(document.body.scrollHeight, document.documentElement.scrollHeight));
    newContentButton.className = "new-content hidden";
  }

  function maximumScroll() {
    return Math.max(
      0,
      Math.max(document.body.scrollHeight, document.documentElement.scrollHeight) - window.innerHeight
    );
  }

  function readablePageHeight() {
    var header = document.querySelector(".app-header");
    var footer = document.querySelector(".bottom-nav");
    var headerHeight = header ? header.getBoundingClientRect().height : 0;
    var footerHeight = footer ? footer.getBoundingClientRect().height : 0;
    var style = window.getComputedStyle(document.body);
    var fontSize = parseFloat(style.fontSize) || 20;
    var lineHeight = parseFloat(style.lineHeight) || fontSize * 1.55;
    var overlapHeight = lineHeight * 2;
    return Math.max(
      140,
      window.innerHeight - headerHeight - footerHeight - overlapHeight
    );
  }

  function updatePageTurnButtons() {
    var current = window.pageYOffset;
    var maximum = maximumScroll();
    pageUpButton.disabled = current <= 1;
    pageDownButton.disabled = current >= maximum - 1;
  }

  function turnPage(direction) {
    var target = window.pageYOffset + direction * readablePageHeight();
    target = Math.max(0, Math.min(maximumScroll(), target));
    window.scrollTo(0, target);
    setTimeout(updatePageTurnButtons, 0);
  }

  function textElement(tag, text, className) {
    var element = document.createElement(tag);
    if (className) {
      element.className = className;
    }
    element.textContent = text || "";
    return element;
  }

  function addLinks(container, links) {
    if (!links || !links.length) {
      return;
    }
    var compactLinks = [];
    var normalLinks = [];
    for (var i = 0; i < links.length; i += 1) {
      if (links[i].compact) {
        compactLinks.push(links[i]);
      } else {
        normalLinks.push(links[i]);
      }
    }
    if (compactLinks.length) {
      var citations = document.createElement("span");
      citations.className = "citation-links";
      for (var citationIndex = 0; citationIndex < compactLinks.length; citationIndex += 1) {
        var citation = document.createElement("a");
        citation.className = "citation-chip";
        citation.href = compactLinks[citationIndex].href;
        citation.rel = "noreferrer";
        citation.appendChild(textElement("span", "↗", "citation-icon"));
        citation.appendChild(document.createTextNode(
          compactLinks[citationIndex].text || "Source"
        ));
        citations.appendChild(citation);
      }
      container.appendChild(citations);
    }
    if (!normalLinks.length) {
      return;
    }
    var list = document.createElement("ul");
    list.className = "block-links";
    for (var normalIndex = 0; normalIndex < normalLinks.length; normalIndex += 1) {
      var item = document.createElement("li");
      var anchor = document.createElement("a");
      anchor.href = normalLinks[normalIndex].href;
      anchor.textContent = normalLinks[normalIndex].text || normalLinks[normalIndex].href;
      anchor.rel = "noreferrer";
      item.appendChild(anchor);
      list.appendChild(item);
    }
    container.appendChild(list);
  }

  function renderBlock(container, block) {
    var element;
    if (block.type === "heading") {
      var level = Math.min(6, Math.max(2, Number(block.level || 2)));
      element = textElement("h" + level, block.text);
    } else if (block.type === "code") {
      element = textElement("pre", block.text);
    } else if (block.type === "quote") {
      element = textElement("blockquote", block.text);
    } else if (block.type === "ordered_list" || block.type === "unordered_list") {
      element = document.createElement(block.type === "ordered_list" ? "ol" : "ul");
      var items = block.items || [];
      for (var itemIndex = 0; itemIndex < items.length; itemIndex += 1) {
        element.appendChild(textElement("li", items[itemIndex]));
      }
    } else if (block.type === "simple_table") {
      element = document.createElement("div");
      element.className = "table-wrap";
      var table = document.createElement("table");
      var rows = block.rows || [];
      for (var rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
        var row = document.createElement("tr");
        for (var cellIndex = 0; cellIndex < rows[rowIndex].length; cellIndex += 1) {
          row.appendChild(textElement(rowIndex === 0 ? "th" : "td", rows[rowIndex][cellIndex]));
        }
        table.appendChild(row);
      }
      element.appendChild(table);
    } else if (block.type === "image") {
      element = document.createElement("figure");
      element.className = "image-block";
      var imageUrl = block.image_url || block.remote_url || "";
      if (imageUrl) {
        var image = document.createElement("img");
        image.src = imageUrl;
        image.alt = block.text || "ChatGPT image";
        image.loading = "lazy";
        image.addEventListener("error", function () {
          image.style.display = "none";
          var failed = textElement("p", "[图片暂时无法加载]", "image-placeholder");
          element.insertBefore(failed, element.firstChild);
        });
        element.appendChild(image);
      } else {
        element.appendChild(textElement(
          "p",
          "[图片正在从 Chrome 获取…]",
          "image-placeholder"
        ));
      }
      if (block.text) {
        element.appendChild(textElement("figcaption", block.text));
      }
    } else {
      element = textElement("p", block.text);
    }
    container.appendChild(element);
    addLinks(container, block.links);
  }

  function messageFingerprint(message) {
    return JSON.stringify({
      role: message.role,
      streaming: message.streaming,
      blocks: message.blocks
    });
  }

  function buildMessage(message) {
    var article = document.createElement("article");
    article.className = "message message-" + message.role;
    article.setAttribute("data-message-id", message.id);
    var roleLabel = message.role === "user"
      ? "YOU / 你"
      : message.role === "assistant"
        ? "CHATGPT"
        : message.role.toUpperCase();
    article.appendChild(textElement("h2", roleLabel, "message-role"));
    var body = document.createElement("div");
    body.className = "message-body";
    var blocks = message.blocks || [];
    for (var i = 0; i < blocks.length; i += 1) {
      renderBlock(body, blocks[i]);
    }
    article.appendChild(body);
    return article;
  }

  function restoreScroll() {
    if (!currentConversationId) {
      return;
    }
    try {
      var saved = Number(localStorage.getItem("scroll:" + view + ":" + currentConversationId));
      if (saved > 0) {
        window.scrollTo(0, saved);
      }
    } catch (_error) {
      // Storage can be unavailable in private browsing.
    }
  }

  function renderMessages(messages, conversationChanged) {
    var shouldFollow = followEnabled() && nearBottom();
    if (conversationChanged) {
      messagesRoot.textContent = "";
      renderedMessages = {};
    }
    var present = {};
    var changed = false;
    for (var i = 0; i < messages.length; i += 1) {
      var message = messages[i];
      var fingerprint = messageFingerprint(message);
      present[message.id] = true;
      var existing = messagesRoot.querySelector("[data-message-id='" + cssEscape(message.id) + "']");
      if (!existing) {
        messagesRoot.appendChild(buildMessage(message));
        renderedMessages[message.id] = fingerprint;
        changed = true;
      } else if (renderedMessages[message.id] !== fingerprint) {
        messagesRoot.replaceChild(buildMessage(message), existing);
        renderedMessages[message.id] = fingerprint;
        changed = true;
      }
    }
    var existingMessages = messagesRoot.querySelectorAll("[data-message-id]");
    for (var oldIndex = 0; oldIndex < existingMessages.length; oldIndex += 1) {
      var id = existingMessages[oldIndex].getAttribute("data-message-id");
      if (!present[id]) {
        messagesRoot.removeChild(existingMessages[oldIndex]);
        delete renderedMessages[id];
        changed = true;
      }
    }
    if (changed && !firstRender) {
      if (shouldFollow) {
        setTimeout(latest, 0);
      } else {
        newContentButton.className = "new-content";
      }
    }
  }

  function cssEscape(value) {
    return String(value).replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  }

  function renderState(state) {
    if (!state.available) {
      title.textContent = view === "bridge"
        ? "尚未选择历史对话"
        : "等待 ChatGPT";
      connectionStatus.textContent = view === "bridge"
        ? "请从“选择历史”中打开一篇对话。"
        : "请在 Chrome 中打开 ChatGPT，并在扩展中选为当前对话。";
      generationStatus.textContent = "";
      return;
    }
    var conversationChanged = state.page.id !== currentConversationId;
    currentConversationId = state.page.id;
    title.textContent = state.page.title || "ChatGPT";
    connectionStatus.textContent = view === "bridge"
      ? "专用 Bridge 标签页"
      : "正在镜像 Chrome 当前对话";
    if (Date.now() < forceSyncNoticeUntil) {
      connectionStatus.textContent = "强制同步完成，已读取 Chrome 最新页面";
    }
    renderMessages(state.messages || [], conversationChanged);
    if (state.page.status === "streaming") {
      generationStatus.textContent = "正在生成…";
      generationStatus.className = "generation-status is-streaming";
    } else if (state.page.status === "settling") {
      generationStatus.textContent = "正在完成…";
      generationStatus.className = "generation-status is-streaming";
    } else if (state.page.status === "loading") {
      generationStatus.textContent = "正在加载…";
      generationStatus.className = "generation-status";
    } else if (state.page.status === "error") {
      generationStatus.textContent = "内容提取失败";
      generationStatus.className = "generation-status";
    } else {
      generationStatus.textContent = "已完成";
      generationStatus.className = "generation-status";
    }
    updatePageTurnButtons();
    if (firstRender) {
      firstRender = false;
      setTimeout(function () {
        if (followEnabled() && state.page.status === "streaming") {
          latest();
        } else {
          restoreScroll();
        }
      }, 0);
    }
  }

  function schedulePoll(delay) {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(poll, delay);
  }

  function poll() {
    if (pollInFlight) {
      return;
    }
    pollInFlight = true;
    fetchJSON("/api/views/" + view + "?since=" + version, { cache: "no-store" })
      .then(function (result) {
        pollInFlight = false;
        connectionStatus.className = "status";
        version = result.version;
        if (result.changed && result.state) {
          renderState(result.state);
          schedulePoll(
            result.state.page.status === "streaming" || result.state.page.status === "settling"
              ? pollConfig.streaming
              : pollConfig.idle
          );
        } else {
          schedulePoll(pollConfig.idle);
        }
      })
      .catch(function () {
        pollInFlight = false;
        connectionStatus.textContent = "Mac 服务暂不可用，正在重试…";
        connectionStatus.className = "status error";
        schedulePoll(5000);
      });
  }

  function monitorCommand() {
    if (!commandId || commandInFlight) {
      return;
    }
    commandInFlight = true;
    connectionStatus.textContent = "正在 Chrome 中打开历史对话…";
    fetchJSON("/api/commands/" + encodeURIComponent(commandId), { cache: "no-store" })
      .then(function (result) {
        commandInFlight = false;
        var command = result.command;
        if (command.status === "succeeded") {
          commandId = "";
          if (history.replaceState) {
            history.replaceState(null, "", "/?view=bridge");
          }
          version = -1;
          poll();
          return;
        }
        if (command.status === "failed" || command.status === "superseded") {
          commandId = "";
          connectionStatus.textContent = command.error || "未能完成这个请求。";
          return;
        }
        commandTimer = setTimeout(monitorCommand, 1000);
      })
      .catch(function () {
        commandInFlight = false;
        commandTimer = setTimeout(monitorCommand, 2000);
      });
  }

  function requestRefresh() {
    postJSON("/api/commands", {
      type: view === "bridge" ? "refresh_bridge" : "refresh_current"
    }).then(function () {
      connectionStatus.textContent = "已请求刷新…";
      version = -1;
      setTimeout(poll, 700);
    }).catch(function () {
      connectionStatus.textContent = "无法请求刷新。";
    });
  }

  document.addEventListener("kindle:force-sync-started", function () {
    forceSyncNoticeUntil = 0;
    connectionStatus.textContent = "正在重新加载 Chrome ChatGPT 网页…";
    connectionStatus.className = "status";
  });
  document.addEventListener("kindle:force-sync-succeeded", function () {
    forceSyncNoticeUntil = Date.now() + 5000;
    connectionStatus.textContent = "强制同步完成，正在读取最新内容…";
    connectionStatus.className = "status";
    version = -1;
    clearTimeout(pollTimer);
    poll();
    setTimeout(function () {
      if (Date.now() >= forceSyncNoticeUntil) {
        connectionStatus.textContent = view === "bridge"
          ? "专用 Bridge 标签页"
          : "正在镜像 Chrome 当前对话";
        version = -1;
        poll();
      }
    }, 5100);
  });
  document.addEventListener("kindle:force-sync-failed", function (event) {
    forceSyncNoticeUntil = 0;
    connectionStatus.textContent = event.detail.error || "强制同步未能完成。";
    connectionStatus.className = "status error";
  });

  document.getElementById("refresh-bottom").addEventListener("click", requestRefresh);
  pageUpButton.addEventListener("click", function () { turnPage(-1); });
  pageDownButton.addEventListener("click", function () { turnPage(1); });

  document.getElementById("top").addEventListener("click", function () {
    window.scrollTo(0, 0);
  });
  document.getElementById("latest").addEventListener("click", latest);
  newContentButton.addEventListener("click", latest);
  follow.addEventListener("click", function () {
    setFollow(followEnabled() ? "off" : "on");
    try {
      localStorage.setItem("follow-latest", followEnabled() ? "on" : "off");
    } catch (_error) {
      // Ignore storage failures.
    }
    if (followEnabled()) {
      latest();
    }
  });

  var saveScrollTimer = null;
  window.addEventListener("scroll", function () {
    updatePageTurnButtons();
    clearTimeout(saveScrollTimer);
    saveScrollTimer = setTimeout(function () {
      if (!currentConversationId) {
        return;
      }
      try {
        localStorage.setItem(
          "scroll:" + view + ":" + currentConversationId,
          String(window.pageYOffset)
        );
      } catch (_error) {
        // Ignore storage failures.
      }
    }, 300);
  });

  function resume() {
    var now = Date.now();
    if (now - lastResumeAt < 500) {
      return;
    }
    lastResumeAt = now;
    clearTimeout(pollTimer);
    clearTimeout(commandTimer);
    version = -1;
    poll();
    if (commandId) {
      monitorCommand();
    }
  }

  window.addEventListener("pageshow", resume);
  window.addEventListener("focus", resume);
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden) {
      resume();
    }
  });
  window.addEventListener("online", resume);
  window.addEventListener("resize", updatePageTurnButtons);

  try {
    setFollow(localStorage.getItem("follow-latest") === "off" ? "off" : "on");
  } catch (_error) {
    setFollow("on");
  }

  fetchJSON("/api/config", { cache: "no-store" }).then(function (config) {
    window.KindleUI.setBridgeAvailability(Boolean(config.bridge_available));
    pollConfig.streaming = Number(
      window.KindleUI.readSetting("streaming-poll-ms", String(config.streaming_poll_ms || 1000))
    );
    pollConfig.idle = Number(
      window.KindleUI.readSetting("idle-poll-ms", String(config.idle_poll_ms || 7000))
    );
  }).catch(function () {
    // Defaults are suitable for Silk 80.
  });

  resume();
  updatePageTurnButtons();
}());
