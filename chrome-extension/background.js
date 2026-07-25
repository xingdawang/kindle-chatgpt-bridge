"use strict";

var SERVICE_NAME = "kindle-chatgpt-bridge";
var DEFAULT_PORT = 8766;
var DEFAULT_SPAN = 50;
var SERVICE_VERIFY_TTL_MS = 30000;
var FORCE_SYNC_TIMEOUT_MS = 45000;
var cachedBase = "";
var cachedBaseVerifiedAt = 0;
var currentTabId = 0;
var bridgeTabId = 0;
var pendingCommand = null;
var pollInFlight = false;
var lastPollAt = 0;
var fastPollTimer = null;
var imageUrlCache = new Map();
var imageInflight = new Map();
var ready = loadState();

async function loadState() {
  var stored = await chrome.storage.local.get([
    "currentTabId",
    "bridgeTabId",
    "cachedBase",
    "pendingCommand",
    "preferredPort",
    "portSearchSpan"
  ]);
  currentTabId = Number(stored.currentTabId || 0);
  bridgeTabId = Number(stored.bridgeTabId || 0);
  cachedBase = String(stored.cachedBase || "");
  pendingCommand = stored.pendingCommand || null;
  if (currentTabId) {
    try {
      var currentTab = await chrome.tabs.get(currentTabId);
      if (!isChatGPTUrl(currentTab.url || "") || currentTabId === bridgeTabId) {
        currentTabId = 0;
      }
    } catch (_error) {
      currentTabId = 0;
    }
  }
  if (bridgeTabId) {
    try {
      var bridgeTab = await chrome.tabs.get(bridgeTabId);
      if (!isChatGPTUrl(bridgeTab.url || "")) {
        bridgeTabId = 0;
      }
    } catch (_error) {
      bridgeTabId = 0;
    }
  }
  await chrome.storage.local.set({
    currentTabId: currentTabId,
    bridgeTabId: bridgeTabId
  });
}

function fetchWithTimeout(url, options, timeoutMs) {
  var controller = new AbortController();
  var timer = setTimeout(function () { controller.abort(); }, timeoutMs || 700);
  var requestOptions = Object.assign({}, options || {}, { signal: controller.signal });
  return fetch(url, requestOptions).finally(function () { clearTimeout(timer); });
}

function validHealth(data) {
  return data && data.service === SERVICE_NAME && data.port;
}

async function probePort(port) {
  var base = "http://127.0.0.1:" + port;
  try {
    var response = await fetchWithTimeout(base + "/api/health", { cache: "no-store" }, 500);
    if (!response.ok) {
      return "";
    }
    var data = await response.json();
    return validHealth(data) ? base : "";
  } catch (_error) {
    return "";
  }
}

async function discoverService(force) {
  await ready;
  if (cachedBase && !force) {
    if (Date.now() - cachedBaseVerifiedAt < SERVICE_VERIFY_TTL_MS) {
      return cachedBase;
    }
    var cachedPort = Number(cachedBase.split(":").pop());
    var cached = await probePort(cachedPort);
    if (cached) {
      cachedBaseVerifiedAt = Date.now();
      return cached;
    }
  }
  var stored = await chrome.storage.local.get(["preferredPort", "portSearchSpan"]);
  var preferred = Number(stored.preferredPort || DEFAULT_PORT);
  var span = Math.min(
    100,
    Math.max(
      0,
      Number(stored.portSearchSpan === undefined ? DEFAULT_SPAN : stored.portSearchSpan)
    )
  );
  for (var offset = 0; offset <= span; offset += 10) {
    var probes = [];
    for (var inner = 0; inner < 10 && offset + inner <= span; inner += 1) {
      probes.push(probePort(preferred + offset + inner));
    }
    var results = await Promise.all(probes);
    for (var i = 0; i < results.length; i += 1) {
      if (results[i]) {
        cachedBase = results[i];
        cachedBaseVerifiedAt = Date.now();
        await chrome.storage.local.set({ cachedBase: cachedBase });
        return cachedBase;
      }
    }
  }
  cachedBase = "";
  cachedBaseVerifiedAt = 0;
  await chrome.storage.local.remove("cachedBase");
  throw new Error("Local Kindle ChatGPT Bridge service not found");
}

async function api(path, options) {
  var base = await discoverService(false);
  try {
    var response = await fetchWithTimeout(
      base + path,
      Object.assign({
        cache: "no-store",
        headers: { "X-Bridge-Client": "chatgpt-kindle-extension" }
      }, options || {}),
      5000
    );
    if (!response.ok) {
      throw new Error("HTTP " + response.status);
    }
    cachedBaseVerifiedAt = Date.now();
    return response.json();
  } catch (firstError) {
    cachedBaseVerifiedAt = 0;
    base = await discoverService(true);
    var retry = await fetchWithTimeout(
      base + path,
      Object.assign({
        cache: "no-store",
        headers: { "X-Bridge-Client": "chatgpt-kindle-extension" }
      }, options || {}),
      5000
    );
    if (!retry.ok) {
      throw new Error("HTTP " + retry.status);
    }
    cachedBaseVerifiedAt = Date.now();
    return retry.json();
  }
}

function jsonOptions(value) {
  return {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Bridge-Client": "chatgpt-kindle-extension"
    },
    body: JSON.stringify(value)
  };
}

function trustedImageSource(source) {
  if (/^data:image\/(png|jpeg|gif|webp|bmp);/i.test(source)) {
    return true;
  }
  try {
    var parsed = new URL(source);
    return parsed.protocol === "https:" && (
      parsed.hostname === "chatgpt.com" ||
      parsed.hostname === "openai.com" ||
      parsed.hostname.endsWith(".openai.com") ||
      parsed.hostname.endsWith(".oaiusercontent.com") ||
      parsed.hostname.endsWith(".oaistatic.com")
    );
  } catch (_error) {
    return false;
  }
}

function allowedImageContentType(contentType) {
  return /^(image\/png|image\/jpeg|image\/gif|image\/webp|image\/bmp)(?:;|$)/i.test(
    contentType || ""
  );
}

async function cacheImageSource(source) {
  if (!source || !trustedImageSource(source)) {
    return "";
  }
  if (imageUrlCache.has(source)) {
    return imageUrlCache.get(source);
  }
  if (imageInflight.has(source)) {
    return imageInflight.get(source);
  }
  var pending = (async function () {
    var response = await fetchWithTimeout(
      source,
      { cache: "force-cache", credentials: "include" },
      15000
    );
    if (!response.ok) {
      throw new Error("Image HTTP " + response.status);
    }
    var contentType = response.headers.get("Content-Type") || "";
    if (!allowedImageContentType(contentType)) {
      throw new Error("Unsupported image type");
    }
    var packed = await response.arrayBuffer();
    if (!packed.byteLength || packed.byteLength > 12 * 1024 * 1024) {
      throw new Error("Image is too large");
    }
    var result = await api("/api/extension/images", {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-Bridge-Client": "chatgpt-kindle-extension",
        "X-Image-Content-Type": contentType.split(";", 1)[0]
      },
      body: packed
    });
    imageUrlCache.set(source, result.image_url);
    return result.image_url;
  }());
  imageInflight.set(source, pending);
  try {
    return await pending;
  } finally {
    imageInflight.delete(source);
  }
}

function snapshotForServer(snapshot, source, tabId) {
  var copy = JSON.parse(JSON.stringify(snapshot));
  copy.source = source;
  copy.tab_id = tabId;
  var messages = copy.messages || [];
  for (var messageIndex = 0; messageIndex < messages.length; messageIndex += 1) {
    var blocks = messages[messageIndex].blocks || [];
    for (var blockIndex = 0; blockIndex < blocks.length; blockIndex += 1) {
      var block = blocks[blockIndex];
      if (block.type !== "image") {
        continue;
      }
      var sourceUrl = String(block.src || "");
      var localUrl = imageUrlCache.get(sourceUrl);
      delete block.src;
      if (localUrl) {
        block.image_url = localUrl;
      } else if (/^https:\/\//i.test(sourceUrl)) {
        block.remote_url = sourceUrl.slice(0, 2000);
      }
    }
  }
  return copy;
}

async function hydrateSnapshotImages(snapshot, source, tabId) {
  var sources = [];
  var seen = new Set();
  var messages = snapshot.messages || [];
  for (var messageIndex = 0; messageIndex < messages.length; messageIndex += 1) {
    var blocks = messages[messageIndex].blocks || [];
    for (var blockIndex = 0; blockIndex < blocks.length; blockIndex += 1) {
      var block = blocks[blockIndex];
      var sourceUrl = block.type === "image" ? String(block.src || "") : "";
      if (
        sourceUrl &&
        trustedImageSource(sourceUrl) &&
        !imageUrlCache.has(sourceUrl) &&
        !seen.has(sourceUrl)
      ) {
        seen.add(sourceUrl);
        sources.push(sourceUrl);
      }
    }
  }
  if (!sources.length) {
    return;
  }
  var results = await Promise.allSettled(sources.map(cacheImageSource));
  var changed = results.some(function (result) {
    return result.status === "fulfilled" && result.value;
  });
  if (changed) {
    await api(
      "/api/extension/state",
      jsonOptions(snapshotForServer(snapshot, source, tabId))
    );
  }
}

function isChatGPTUrl(url) {
  try {
    var parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.hostname === "chatgpt.com";
  } catch (_error) {
    return false;
  }
}

function isConversationUrl(url) {
  try {
    var parsed = new URL(url);
    return parsed.protocol === "https:" &&
      parsed.hostname === "chatgpt.com" &&
      (/^\/c\/[^/]+/.test(parsed.pathname) || parsed.pathname === "/" || /^\/g\//.test(parsed.pathname));
  } catch (_error) {
    return false;
  }
}

async function setCurrentTab(tabId) {
  var tab = await chrome.tabs.get(tabId);
  if (!isChatGPTUrl(tab.url || "")) {
    throw new Error("The selected tab is not chatgpt.com");
  }
  if (tabId === bridgeTabId) {
    throw new Error("The Bridge tab cannot be the Current tab");
  }
  currentTabId = tabId;
  await chrome.storage.local.set({ currentTabId: currentTabId });
  try {
    await chrome.tabs.sendMessage(tabId, { type: "extractNow", reason: "selected-current" });
  } catch (_error) {
    // Content script will send an initial snapshot after the next page load.
  }
}

async function sourceForTab(tab) {
  await ready;
  if (!tab || !tab.id) {
    return "";
  }
  if (tab.id === bridgeTabId) {
    return "bridge";
  }
  if (tab.id === currentTabId) {
    return "current";
  }
  if (!currentTabId && tab.active && isChatGPTUrl(tab.url || "")) {
    await setCurrentTab(tab.id);
    return "current";
  }
  return "";
}

async function clearPendingCommand() {
  pendingCommand = null;
  await chrome.storage.local.remove("pendingCommand");
}

async function completePendingCommand() {
  if (!pendingCommand || !pendingCommand.command_id) {
    return;
  }
  var commandId = pendingCommand.command_id;
  var completed = await finishCommand(commandId, "succeeded", "");
  if (completed) {
    await clearPendingCommand();
  }
}

async function uploadSnapshot(message, sender) {
  var source = await sourceForTab(sender.tab);
  if (!source) {
    return { ignored: true };
  }
  var snapshot = message.snapshot;
  var transportSnapshot = snapshotForServer(snapshot, source, sender.tab.id);
  var result = await api("/api/extension/state", jsonOptions(transportSnapshot));
  if (pendingCommand && pendingCommand.command_id) {
    var isForceSnapshot = pendingCommand.kind === "force_sync" &&
      pendingCommand.completion === "snapshot" &&
      pendingCommand.source === source &&
      pendingCommand.tab_id === sender.tab.id &&
      transportSnapshot.document_epoch &&
      transportSnapshot.document_epoch !== pendingCommand.previous_document_epoch;
    var isOpenedConversation = pendingCommand.kind !== "force_sync" &&
      source === "bridge" &&
      transportSnapshot.page &&
      transportSnapshot.page.id === pendingCommand.conversation_id &&
      transportSnapshot.messages &&
      transportSnapshot.messages.length;
    if (isForceSnapshot || isOpenedConversation) {
      await completePendingCommand();
    }
  }
  await hydrateSnapshotImages(snapshot, source, sender.tab.id);
  return result;
}

async function uploadRecents(message, sender) {
  var source = await sourceForTab(sender.tab);
  if (!source) {
    return { ignored: true };
  }
  var result = await api(
    "/api/extension/recents",
    jsonOptions({ recents: message.recents || [] })
  );
  if (
    pendingCommand &&
    pendingCommand.kind === "force_sync" &&
    pendingCommand.completion === "recents" &&
    pendingCommand.source === source &&
    pendingCommand.tab_id === sender.tab.id &&
    message.document_epoch &&
    message.document_epoch !== pendingCommand.previous_document_epoch
  ) {
    await completePendingCommand();
  }
  return result;
}

async function ensureBridgeTab(url) {
  await ready;
  var tab = null;
  if (bridgeTabId) {
    try {
      tab = await chrome.tabs.get(bridgeTabId);
    } catch (_error) {
      tab = null;
    }
  }
  if (!tab) {
    tab = await chrome.tabs.create({
      url: url,
      active: false,
      pinned: true
    });
    bridgeTabId = tab.id;
    await chrome.storage.local.set({ bridgeTabId: bridgeTabId });
  }
  await chrome.tabs.update(bridgeTabId, {
    url: url,
    pinned: true,
    autoDiscardable: false,
    active: false
  });
  try {
    await chrome.tabs.sendMessage(bridgeTabId, {
      type: "extractNow",
      reason: "bridge-navigation"
    });
  } catch (_error) {
    // A newly navigating tab will extract when its content script loads.
  }
  return bridgeTabId;
}

async function finishCommand(commandId, status, error) {
  try {
    return await api(
      "/api/commands/" + encodeURIComponent(commandId) + "/ack",
      jsonOptions({ status: status, error: error || "" })
    );
  } catch (_error) {
    return null;
  }
}

async function beginForceSync(command, tabId, source, completion) {
  if (!tabId) {
    await finishCommand(command.command_id, "failed", "没有可重新加载的 ChatGPT 标签页。");
    return;
  }
  if (pendingCommand && pendingCommand.command_id) {
    await finishCommand(command.command_id, "failed", "已有一个历史打开或强制同步任务正在进行。");
    return;
  }
  var tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch (_error) {
    await finishCommand(command.command_id, "failed", "目标 ChatGPT 标签页已经关闭。");
    return;
  }
  if (!isChatGPTUrl(tab.url || "")) {
    await finishCommand(command.command_id, "failed", "目标标签页不是 ChatGPT 网页。");
    return;
  }

  var safety = {
    ok: true,
    safe: true,
    streaming: false,
    has_draft: false,
    document_epoch: ""
  };
  if (!tab.discarded) {
    try {
      safety = await chrome.tabs.sendMessage(tabId, { type: "prepareForceSync" });
    } catch (_error) {
      await finishCommand(
        command.command_id,
        "failed",
        "ChatGPT 页面尚未准备好，请先在 Chrome 中刷新该标签页。"
      );
      return;
    }
  }
  if (!safety || !safety.ok) {
    await finishCommand(command.command_id, "failed", "无法检查 ChatGPT 页面状态。");
    return;
  }
  if (safety.streaming) {
    await finishCommand(command.command_id, "failed", "ChatGPT 正在生成回答，已取消强制同步。");
    return;
  }
  if (safety.has_draft) {
    await finishCommand(command.command_id, "failed", "输入框中有尚未发送的文字，已取消强制同步。");
    return;
  }

  pendingCommand = {
    kind: "force_sync",
    command_id: command.command_id,
    command_type: command.type,
    tab_id: tabId,
    source: source,
    completion: completion,
    previous_document_epoch: String(safety.document_epoch || ""),
    started_at: Date.now()
  };
  await chrome.storage.local.set({ pendingCommand: pendingCommand });
  try {
    await chrome.tabs.reload(tabId, { bypassCache: true });
  } catch (_error) {
    await finishCommand(command.command_id, "failed", "无法重新加载 ChatGPT 标签页。");
    await clearPendingCommand();
  }
}

async function handleCommand(command) {
  if (!command) {
    return;
  }
  if (command.type === "open_conversation") {
    var target = command.target || {};
    if (!isConversationUrl(target.url || "") || !target.conversation_id) {
      await finishCommand(command.command_id, "failed", "Invalid conversation target");
      return;
    }
    pendingCommand = {
      kind: "open_conversation",
      command_id: command.command_id,
      conversation_id: target.conversation_id,
      started_at: Date.now()
    };
    await chrome.storage.local.set({ pendingCommand: pendingCommand });
    await ensureBridgeTab(target.url);
    return;
  }
  if (command.type === "force_sync_current") {
    await beginForceSync(command, currentTabId, "current", "snapshot");
    return;
  }
  if (command.type === "force_sync_bridge") {
    await beginForceSync(command, bridgeTabId, "bridge", "snapshot");
    return;
  }
  if (command.type === "force_sync_recents") {
    var recentsTabId = currentTabId || bridgeTabId;
    await beginForceSync(
      command,
      recentsTabId,
      recentsTabId === bridgeTabId ? "bridge" : "current",
      "recents"
    );
    return;
  }
  if (command.type === "refresh_current" || command.type === "open_current_conversation") {
    if (!currentTabId) {
      await finishCommand(command.command_id, "failed", "No Current ChatGPT tab selected");
      return;
    }
    await chrome.tabs.sendMessage(currentTabId, { type: "extractNow", reason: command.type });
    await finishCommand(command.command_id, "succeeded", "");
    return;
  }
  if (command.type === "refresh_bridge") {
    if (!bridgeTabId) {
      await finishCommand(command.command_id, "failed", "No Bridge tab available");
      return;
    }
    await chrome.tabs.sendMessage(bridgeTabId, { type: "extractNow", reason: command.type });
    await finishCommand(command.command_id, "succeeded", "");
    return;
  }
  if (command.type === "refresh_recents") {
    var targetTabId = currentTabId || bridgeTabId;
    if (!targetTabId) {
      await finishCommand(command.command_id, "failed", "No ChatGPT tab available");
      return;
    }
    await chrome.tabs.sendMessage(targetTabId, { type: "extractNow", reason: command.type });
    await finishCommand(command.command_id, "succeeded", "");
    return;
  }
  await finishCommand(command.command_id, "failed", "Unsupported command");
}

async function pollCommands(force) {
  if (pollInFlight) {
    return;
  }
  if (!force && Date.now() - lastPollAt < 800) {
    return;
  }
  pollInFlight = true;
  lastPollAt = Date.now();
  try {
    await ready;
    var pendingTimeout = pendingCommand && pendingCommand.kind === "force_sync"
      ? FORCE_SYNC_TIMEOUT_MS
      : 30000;
    if (pendingCommand && Date.now() - pendingCommand.started_at > pendingTimeout) {
      await finishCommand(
        pendingCommand.command_id,
        "failed",
        "等待 ChatGPT 页面重新加载或提取内容超时。"
      );
      await clearPendingCommand();
    }
    var result = await api(
      "/api/commands/next?client_id=" + encodeURIComponent(chrome.runtime.id),
      { method: "GET" }
    );
    if (result.command) {
      await handleCommand(result.command);
    }
  } catch (_error) {
    // The local service may be stopped. A later heartbeat retries discovery.
  } finally {
    pollInFlight = false;
  }
}

function armFastPoll() {
  clearTimeout(fastPollTimer);
  fastPollTimer = setTimeout(function tick() {
    pollCommands(false);
    fastPollTimer = setTimeout(tick, 1000);
  }, 1000);
}

chrome.runtime.onInstalled.addListener(function () {
  chrome.alarms.create("command-poll-fallback", { periodInMinutes: 0.5 });
  armFastPoll();
});

chrome.runtime.onStartup.addListener(function () {
  armFastPoll();
});

chrome.alarms.onAlarm.addListener(function (alarm) {
  if (alarm.name === "command-poll-fallback") {
    pollCommands(true);
    armFastPoll();
  }
});

chrome.tabs.onActivated.addListener(async function (activeInfo) {
  await ready;
  if (activeInfo.tabId === bridgeTabId) {
    return;
  }
  try {
    var tab = await chrome.tabs.get(activeInfo.tabId);
    if (isChatGPTUrl(tab.url || "")) {
      await setCurrentTab(tab.id);
    }
  } catch (_error) {
    // Tab disappeared.
  }
});

chrome.tabs.onRemoved.addListener(async function (tabId) {
  await ready;
  var changes = {};
  if (tabId === currentTabId) {
    currentTabId = 0;
    changes.currentTabId = 0;
  }
  if (tabId === bridgeTabId) {
    bridgeTabId = 0;
    changes.bridgeTabId = 0;
  }
  if (Object.keys(changes).length) {
    await chrome.storage.local.set(changes);
  }
});

chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
  (async function () {
    if (!message || !message.type) {
      return { ok: false };
    }
    if (message.type === "snapshot") {
      return uploadSnapshot(message, sender);
    }
    if (message.type === "recents") {
      return uploadRecents(message, sender);
    }
    if (message.type === "heartbeat") {
      armFastPoll();
      pollCommands(false);
      return { ok: true };
    }
    if (message.type === "setCurrentTab") {
      await setCurrentTab(Number(message.tabId));
      return { ok: true };
    }
    if (message.type === "status") {
      var base = "";
      try {
        base = await discoverService(false);
      } catch (_error) {
        base = "";
      }
      return {
        ok: true,
        connected: Boolean(base),
        base: base,
        currentTabId: currentTabId,
        bridgeTabId: bridgeTabId
      };
    }
    if (message.type === "rediscover") {
      cachedBase = "";
      cachedBaseVerifiedAt = 0;
      await chrome.storage.local.remove("cachedBase");
      var discovered = await discoverService(true);
      return { ok: true, base: discovered };
    }
    return { ok: false };
  }()).then(sendResponse).catch(function (error) {
    sendResponse({ ok: false, error: String(error && error.message || error) });
  });
  return true;
});

armFastPoll();
