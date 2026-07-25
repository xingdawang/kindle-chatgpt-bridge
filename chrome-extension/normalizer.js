(function () {
  "use strict";

  var MAX_TEXT = 100000;
  var BLOCK_SELECTOR = "h1,h2,h3,h4,h5,h6,p,pre,blockquote,ul,ol,table,img";

  function cleanText(value, limit) {
    var text = String(value || "").replace(/\u0000/g, "").replace(/\n{3,}/g, "\n\n").trim();
    return text.slice(0, limit || MAX_TEXT);
  }

  function isCompactCitation(anchor) {
    var label = cleanText(anchor.textContent, 500);
    var marker = [
      anchor.getAttribute("aria-label") || "",
      anchor.getAttribute("data-testid") || "",
      anchor.className || ""
    ].join(" ").toLowerCase();
    return Boolean(
      anchor.querySelector("img,svg") ||
      /\+\d+\s*$/.test(label) ||
      /citation|source|reference/.test(marker)
    );
  }

  function linksFor(element) {
    var links = [];
    var anchors = element.querySelectorAll ? element.querySelectorAll("a[href]") : [];
    for (var i = 0; i < anchors.length && links.length < 50; i += 1) {
      var href = anchors[i].href || "";
      if (/^https?:\/\//i.test(href)) {
        links.push({
          text: cleanText(anchors[i].textContent, 2000) || href,
          href: href.slice(0, 2000),
          compact: isCompactCitation(anchors[i])
        });
      }
    }
    return links;
  }

  function isContentImage(element) {
    var naturalWidth = Number(element.naturalWidth || element.getAttribute("width") || 0);
    var naturalHeight = Number(element.naturalHeight || element.getAttribute("height") || 0);
    var renderedWidth = 0;
    var renderedHeight = 0;
    if (element.getBoundingClientRect) {
      var bounds = element.getBoundingClientRect();
      renderedWidth = Number(bounds.width || 0);
      renderedHeight = Number(bounds.height || 0);
    }
    var largestNatural = Math.max(naturalWidth, naturalHeight);
    var largestRendered = Math.max(renderedWidth, renderedHeight);
    var source = String(element.currentSrc || element.src || "").toLowerCase();
    var insideInteractive = Boolean(element.closest && element.closest("button"));
    var linked = Boolean(element.closest && element.closest("a[href]"));

    if (insideInteractive || /favicon|icon|logo/.test(source)) {
      return false;
    }
    if (largestNatural > 0 && largestNatural <= 96) {
      return false;
    }
    if (linked && largestRendered > 0 && largestRendered <= 64) {
      return false;
    }
    if (largestNatural === 0 && largestRendered > 0 && largestRendered <= 64) {
      return false;
    }
    if (linked && largestNatural === 0 && largestRendered === 0) {
      return false;
    }
    return true;
  }

  function isNestedBlock(element, root) {
    if (element.tagName === "IMG") {
      return !isContentImage(element);
    }
    var parent = element.parentElement;
    while (parent && parent !== root) {
      if (parent.matches && parent.matches(BLOCK_SELECTOR)) {
        return true;
      }
      parent = parent.parentElement;
    }
    return false;
  }

  function textForBlock(element) {
    if (!element.cloneNode) {
      return cleanText(element.textContent);
    }
    var clone = element.cloneNode(true);
    var anchors = clone.querySelectorAll ? clone.querySelectorAll("a[href]") : [];
    for (var i = 0; i < anchors.length; i += 1) {
      if (isCompactCitation(anchors[i])) {
        anchors[i].parentNode.removeChild(anchors[i]);
      }
    }
    return cleanText(clone.textContent);
  }

  function listItems(element) {
    var items = [];
    for (var i = 0; i < element.children.length && items.length < 100; i += 1) {
      if (element.children[i].tagName === "LI") {
        items.push(textForBlock(element.children[i]).slice(0, 20000));
      }
    }
    return items;
  }

  function tableRows(element) {
    var rows = [];
    var rowElements = element.querySelectorAll("tr");
    for (var rowIndex = 0; rowIndex < rowElements.length && rows.length < 100; rowIndex += 1) {
      var row = [];
      var cells = rowElements[rowIndex].querySelectorAll("th,td");
      for (var cellIndex = 0; cellIndex < cells.length && row.length < 20; cellIndex += 1) {
        row.push(cleanText(cells[cellIndex].textContent, 10000));
      }
      if (row.length) {
        rows.push(row);
      }
    }
    return rows;
  }

  function blockFor(element) {
    var tag = element.tagName;
    var block;
    if (/^H[1-6]$/.test(tag)) {
      block = {
        type: "heading",
        level: Number(tag.charAt(1)),
        text: cleanText(element.textContent)
      };
    } else if (tag === "PRE") {
      block = { type: "code", text: cleanText(element.textContent) };
    } else if (tag === "BLOCKQUOTE") {
      block = { type: "quote", text: cleanText(element.textContent) };
    } else if (tag === "UL" || tag === "OL") {
      block = {
        type: tag === "OL" ? "ordered_list" : "unordered_list",
        items: listItems(element)
      };
    } else if (tag === "TABLE") {
      block = { type: "simple_table", rows: tableRows(element) };
    } else if (tag === "IMG") {
      block = {
        type: "image",
        text: cleanText(element.alt || "ChatGPT image", 500),
        src: String(element.currentSrc || element.src || "").slice(0, 200000)
      };
    } else {
      block = { type: "paragraph", text: textForBlock(element) };
    }
    var links = linksFor(element);
    if (links.length) {
      block.links = links;
    }
    return block;
  }

  function extractBlocks(root) {
    if (!root) {
      return [];
    }
    var candidates = root.querySelectorAll ? root.querySelectorAll(BLOCK_SELECTOR) : [];
    var blocks = [];
    var totalCharacters = 0;
    for (var i = 0; i < candidates.length && blocks.length < 200; i += 1) {
      if (isNestedBlock(candidates[i], root)) {
        continue;
      }
      var block = blockFor(candidates[i]);
      var hasValue = block.items ? block.items.length : block.rows ? block.rows.length : block.text;
      if (!hasValue) {
        continue;
      }
      var prior = blocks.length ? blocks[blocks.length - 1] : null;
      if (prior && prior.type === block.type && prior.text && prior.text === block.text) {
        continue;
      }
      totalCharacters += block.text
        ? block.text.length
        : block.items
          ? block.items.join("").length
          : JSON.stringify(block.rows || []).length;
      if (totalCharacters > 500000) {
        blocks.push({ type: "paragraph", text: "[Message truncated for Kindle]" });
        break;
      }
      blocks.push(block);
    }
    if (!blocks.length) {
      var fallback = cleanText(root.textContent);
      if (fallback) {
        blocks.push({ type: "paragraph", text: fallback, links: linksFor(root) });
      }
    }
    return blocks;
  }

  window.KindleNormalizer = {
    cleanText: cleanText,
    extractBlocks: extractBlocks,
    _isCompactCitation: isCompactCitation,
    _isContentImage: isContentImage
  };
}());
