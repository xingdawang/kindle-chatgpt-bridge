(function () {
  "use strict";

  var normalizer = window.KindleNormalizer;
  var EXTRACTOR_VERSION = "2026-07-25.2";

  function hashText(text) {
    var hash = 2166136261;
    for (var i = 0; i < text.length; i += 1) {
      hash ^= text.charCodeAt(i);
      hash += (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24);
    }
    return (hash >>> 0).toString(16);
  }

  function conversationId() {
    var match = location.pathname.match(/^\/c\/([^/?#]+)/);
    if (match) {
      return match[1];
    }
    match = location.pathname.match(/^\/g\/([^/?#]+)/);
    if (match) {
      return "g:" + match[1] + ":" + location.pathname;
    }
    return "new-chat";
  }

  function pageTitle() {
    var title = String(document.title || "ChatGPT")
      .replace(/\s*[|–-]\s*ChatGPT\s*$/i, "")
      .trim();
    return title || "ChatGPT";
  }

  function roleFromTurn(turn, index) {
    var roleNode = turn.matches && turn.matches("[data-message-author-role]")
      ? turn
      : turn.querySelector && turn.querySelector("[data-message-author-role]");
    if (roleNode) {
      var explicit = roleNode.getAttribute("data-message-author-role");
      if (explicit === "user" || explicit === "assistant" || explicit === "system" || explicit === "tool") {
        return explicit;
      }
    }
    var heading = turn.querySelector ? turn.querySelector("h4,h5,h6") : null;
    var headingText = normalizer.cleanText(heading && heading.textContent, 200).toLowerCase();
    if (/you said|你说|您说/.test(headingText)) {
      return "user";
    }
    if (/chatgpt said|assistant|chatgpt 说/.test(headingText)) {
      return "assistant";
    }
    return index % 2 === 0 ? "user" : "assistant";
  }

  function contentRoot(turn, role) {
    var selectors = role === "assistant"
      ? [".markdown", "[data-message-author-role='assistant']"]
      : ["[data-message-author-role='user']", "[data-message-author-role]"];
    for (var i = 0; i < selectors.length; i += 1) {
      var found = turn.matches && turn.matches(selectors[i]) ? turn : turn.querySelector(selectors[i]);
      if (found) {
        return found;
      }
    }
    return turn;
  }

  function messageNodes() {
    var authored = Array.prototype.slice.call(
      document.querySelectorAll("[data-message-author-role='user'],[data-message-author-role='assistant']")
    );
    if (authored.length) {
      var authoredRoots = [];
      for (var i = 0; i < authored.length; i += 1) {
        var turn = authored[i].closest && authored[i].closest("[data-testid^='conversation-turn-'],article");
        var chosen = turn || authored[i];
        if (authoredRoots.indexOf(chosen) === -1) {
          authoredRoots.push(chosen);
        }
      }
      return { nodes: authoredRoots, strategy: "data-message-author-role" };
    }
    var turns = Array.prototype.slice.call(
      document.querySelectorAll("[data-testid^='conversation-turn-'],main article")
    );
    return { nodes: turns, strategy: turns.length ? "conversation-turn" : "none" };
  }

  function extractMessages(streaming) {
    var found = messageNodes();
    var messages = [];
    var startIndex = Math.max(0, found.nodes.length - 250);
    for (var i = startIndex; i < found.nodes.length; i += 1) {
      var node = found.nodes[i];
      var role = roleFromTurn(node, i);
      var root = contentRoot(node, role);
      var blocks = normalizer.extractBlocks(root);
      if (!blocks.length) {
        continue;
      }
      var explicitId = node.getAttribute && (
        node.getAttribute("data-message-id") ||
        node.getAttribute("data-testid")
      );
      var textFingerprint = blocks.map(function (block) {
        return block.text || (block.items || []).join("|") || JSON.stringify(block.rows || []);
      }).join("\n");
      messages.push({
        id: explicitId || role + "-" + i + "-" + hashText(textFingerprint.slice(0, 2000)),
        role: role,
        streaming: Boolean(streaming && role === "assistant" && i === found.nodes.length - 1),
        blocks: blocks
      });
    }
    return { messages: messages, strategy: found.strategy };
  }

  function hasStopButton() {
    var direct = document.querySelector(
      "button[data-testid='stop-button'],button[aria-label*='Stop'],button[title*='Stop']"
    );
    if (direct) {
      return true;
    }
    var buttons = document.querySelectorAll("button");
    for (var i = 0; i < buttons.length; i += 1) {
      var text = normalizer.cleanText(buttons[i].textContent, 100);
      if (/^(stop|停止生成|停止)$/i.test(text)) {
        return true;
      }
    }
    return false;
  }

  function hasComposerDraft() {
    var candidates = document.querySelectorAll(
      "#prompt-textarea,[data-testid='prompt-textarea'],form textarea,form [contenteditable='true']"
    );
    for (var i = 0; i < candidates.length; i += 1) {
      var value = typeof candidates[i].value === "string"
        ? candidates[i].value
        : candidates[i].innerText || candidates[i].textContent || "";
      if (normalizer.cleanText(value, 10_000).trim()) {
        return true;
      }
    }
    return false;
  }

  function reloadSafety() {
    var streaming = hasStopButton();
    var hasDraft = hasComposerDraft();
    return {
      safe: !streaming && !hasDraft,
      streaming: streaming,
      has_draft: hasDraft
    };
  }

  function markerText(node) {
    if (!node || !node.getAttribute) {
      return "";
    }
    return [
      node.getAttribute("aria-label") || "",
      node.getAttribute("title") || "",
      node.getAttribute("data-testid") || "",
      String(node.className || "")
    ].join(" ").toLowerCase();
  }

  function sectionMarker(text) {
    var clean = normalizer.cleanText(text, 200).toLowerCase();
    if (clean.length > 80) {
      return null;
    }
    if (/^(pinned|置顶|已置顶)/.test(clean)) {
      return true;
    }
    if (/^(recents?|recent chats?|chats?|today|yesterday|previous|最近|今天|昨天|聊天)/.test(clean)) {
      return false;
    }
    return null;
  }

  function isPinnedConversation(anchor) {
    var item = anchor.closest
      ? anchor.closest("[data-testid*='conversation'],li,[role='listitem']")
      : null;
    var context = item || anchor.parentElement || anchor;
    var cursor = context;
    for (var depth = 0; cursor && depth < 5; depth += 1) {
      if (/pinned|unpin|置顶|取消置顶/.test(markerText(cursor))) {
        return true;
      }
      var controls = depth <= 1 && cursor.querySelectorAll
        ? cursor.querySelectorAll("button,[aria-label],[title]")
        : [];
      for (var controlIndex = 0; controlIndex < controls.length; controlIndex += 1) {
        if (/unpin|取消置顶|已置顶/.test(markerText(controls[controlIndex]))) {
          return true;
        }
      }
      cursor = cursor.parentElement;
    }

    cursor = context;
    for (var level = 0; cursor && level < 5; level += 1) {
      var ownHeading = cursor.querySelector
        ? cursor.querySelector(":scope > h1,:scope > h2,:scope > h3,:scope > h4,:scope > [role='heading']")
        : null;
      var ownState = ownHeading ? sectionMarker(ownHeading.textContent) : null;
      if (ownState !== null) {
        return ownState;
      }
      var sibling = cursor.previousElementSibling;
      for (var siblingCount = 0; sibling && siblingCount < 5; siblingCount += 1) {
        var hasConversationLinks = sibling.querySelectorAll
          ? sibling.querySelectorAll("a[href*='/c/']").length > 0
          : false;
        var state = hasConversationLinks ? null : sectionMarker(sibling.textContent);
        if (state !== null) {
          return state;
        }
        sibling = sibling.previousElementSibling;
      }
      cursor = cursor.parentElement;
    }
    return false;
  }

  function extractRecents(limit) {
    var anchors = document.querySelectorAll("a[href]");
    var result = [];
    var seen = {};
    for (var i = 0; i < anchors.length; i += 1) {
      var href = anchors[i].href || "";
      var match = href.match(/^https:\/\/chatgpt\.com\/c\/([^/?#]+)/);
      if (!match || seen[match[1]]) {
        continue;
      }
      var title = normalizer.cleanText(
        anchors[i].getAttribute("title") || anchors[i].textContent,
        500
      );
      if (!title) {
        continue;
      }
      seen[match[1]] = true;
      result.push({
        conversation_id: match[1],
        title: title,
        url: "https://chatgpt.com/c/" + match[1],
        pinned: isPinnedConversation(anchors[i])
      });
    }
    result.sort(function (left, right) {
      return Number(Boolean(right.pinned)) - Number(Boolean(left.pinned));
    });
    return result.slice(0, limit);
  }

  function extract(options) {
    var streaming = hasStopButton();
    var extracted = extractMessages(streaming);
    return {
      page: {
        id: conversationId(),
        title: pageTitle(),
        url: location.href,
        native_streaming: streaming
      },
      messages: extracted.messages,
      recents: extractRecents((options && options.recentLimit) || 25),
      diagnostics: {
        extractor_version: EXTRACTOR_VERSION,
        strategy: extracted.strategy,
        message_count: extracted.messages.length
      }
    };
  }

  window.KindleExtractor = {
    extract: extract,
    hashText: hashText,
    _isPinnedConversation: isPinnedConversation,
    _reloadSafety: reloadSafety
  };
}());
