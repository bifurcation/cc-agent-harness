// Commons Citizen — Minimal streaming UI with collapsible turn usage details panel

const state = {
  history: [],
  turns: [],
  selectedTurnId: null,
  panelOpen: false, // Hidden by default
  streaming: false,
  health: null,
  archiveLicense: "all",
  archiveCategory: "all",
  archiveQuery: "",
  archiveItems: [],
};

const els = {
  tabs: [...document.querySelectorAll(".nav-tab")],
  viewChat: document.getElementById("view-chat"),
  viewArchive: document.getElementById("view-archive"),
  archiveCount: document.getElementById("archive-count"),
  statusDot: document.getElementById("status-dot"),
  modeCaption: document.getElementById("mode-caption"),
  panelToggleBtn: document.getElementById("panel-toggle-btn"),
  panelCloseBtn: document.getElementById("panel-close-btn"),
  inspectorPanel: document.getElementById("inspector-panel"),
  modeSelect: document.getElementById("mode-select"),
  messagesScroll: document.getElementById("messages-scroll"),
  emptyState: document.getElementById("empty-state"),
  messagesList: document.getElementById("messages-list"),
  chatForm: document.getElementById("chat-form"),
  promptInput: document.getElementById("prompt-input"),
  sendBtn: document.getElementById("send-btn"),
  clearChatBtn: document.getElementById("clear-chat-btn"),
  inspectorSubtitle: document.getElementById("inspector-subtitle"),
  metricSteps: document.getElementById("metric-steps"),
  metricCcBy: document.getElementById("metric-ccby"),
  metricCc0: document.getElementById("metric-cc0"),
  usageCcByList: document.getElementById("usage-ccby-list"),
  usageCc0List: document.getElementById("usage-cc0-list"),
  traceCount: document.getElementById("trace-count"),
  traceList: document.getElementById("trace-list"),
  archiveStatsText: document.getElementById("archive-stats-text"),
  archiveSearch: document.getElementById("archive-search"),
  archiveCategories: document.getElementById("archive-categories"),
  archiveGrid: document.getElementById("archive-grid"),
};

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : "#";
  } catch {
    return "#";
  }
}

function renderInlineMarkdown(escapedLine) {
  return escapedLine
    .replace(/!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/g, (_m, alt, url) => {
      return `<img class="msg-inline-img" src="${safeUrl(url)}" alt="${alt}" loading="lazy" onerror="this.remove()" />`;
    })
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label, url) => {
      return `<a href="${safeUrl(url)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    })
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[\s(])\*([^*]+)\*/g, "$1<em>$2</em>");
}

function renderMarkdown(raw) {
  if (!raw) return "";
  const lines = escapeHtml(raw).split(/\r?\n/);
  const out = [];
  let inUl = false;
  let inOl = false;

  const closeLists = () => {
    if (inUl) {
      out.push("</ul>");
      inUl = false;
    }
    if (inOl) {
      out.push("</ol>");
      inOl = false;
    }
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      closeLists();
      continue;
    }
    const standaloneImg = trimmed.match(/^!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)$/);
    if (standaloneImg) {
      closeLists();
      const [, alt, url] = standaloneImg;
      out.push(
        `<figure class="msg-figure"><img src="${safeUrl(url)}" alt="${alt}" loading="lazy" onerror="this.closest('figure').remove()" />${alt ? `<figcaption>${alt}</figcaption>` : ""}</figure>`,
      );
      continue;
    }
    if (/^---+$/.test(trimmed)) {
      closeLists();
      out.push("<hr />");
      continue;
    }
    if (trimmed.startsWith("### ")) {
      closeLists();
      out.push(`<h3>${renderInlineMarkdown(trimmed.slice(4))}</h3>`);
      continue;
    }
    if (trimmed.startsWith("&gt; ")) {
      closeLists();
      out.push(`<blockquote>${renderInlineMarkdown(trimmed.slice(5))}</blockquote>`);
      continue;
    }
    if (/^[-*]\s+/.test(trimmed)) {
      if (inOl) {
        out.push("</ol>");
        inOl = false;
      }
      if (!inUl) {
        out.push("<ul>");
        inUl = true;
      }
      out.push(`<li>${renderInlineMarkdown(trimmed.replace(/^[-*]\s+/, ""))}</li>`);
      continue;
    }
    if (/^\d+\.\s+/.test(trimmed)) {
      if (inUl) {
        out.push("</ul>");
        inUl = false;
      }
      if (!inOl) {
        out.push("<ol>");
        inOl = true;
      }
      out.push(`<li>${renderInlineMarkdown(trimmed.replace(/^\d+\.\s+/, ""))}</li>`);
      continue;
    }

    closeLists();
    out.push(`<p>${renderInlineMarkdown(trimmed)}</p>`);
  }

  closeLists();
  return out.join("");
}

function setPanelOpen(open) {
  state.panelOpen = open;
  els.inspectorPanel.classList.toggle("hidden", !open);
  els.panelToggleBtn.classList.toggle("active", open);
  els.panelToggleBtn.setAttribute("aria-expanded", String(open));
  els.panelToggleBtn.title = open ? "Hide usage details" : "Show usage details";
}

function updateStatus() {
  if (!state.health) return;
  if (!state.health.ok) {
    els.statusDot.className = "status-dot status-error";
    els.statusDot.title = "Database not ready";
    els.modeCaption.textContent = "Database not ready";
    return;
  }

  const configured = (state.health.providers || []).find((p) => p.configured);
  const mode = els.modeSelect.value;
  if (mode === "demo" || (!configured && mode === "auto")) {
    els.statusDot.className = "status-dot status-demo";
    els.statusDot.title = "Demo loop (no API key)";
    els.modeCaption.textContent = "Demo mode";
  } else if (configured) {
    els.statusDot.className = "status-dot status-live";
    els.statusDot.title = `Live: ${configured.id}/${configured.defaultModel}`;
    els.modeCaption.textContent = configured.defaultModel;
  } else {
    els.statusDot.className = "status-dot status-error";
    els.statusDot.title = "No API key configured";
    els.modeCaption.textContent = "No API key configured";
  }
}

async function fetchHealth() {
  try {
    const res = await fetch("/api/health");
    const data = await res.json();
    state.health = data;
    if (data.ok && data.stats) {
      els.archiveCount.textContent = String(data.stats.total);
      els.archiveStatsText.textContent = `${data.stats.total} records · ${data.stats.ccBy} CC-BY · ${data.stats.cc0} CC-0`;
      renderCategoryChips(data.stats.categories || []);
    }
    updateStatus();
  } catch (err) {
    state.health = { ok: false, error: err.message };
    updateStatus();
  }
}

function renderCategoryChips(categories) {
  const chips = [
    `<button class="cat-chip ${state.archiveCategory === "all" ? "active" : ""}" data-cat="all">All</button>`,
    ...categories.map(
      (c) =>
        `<button class="cat-chip ${state.archiveCategory === c.category ? "active" : ""}" data-cat="${escapeHtml(c.category)}">${escapeHtml(c.category)}</button>`,
    ),
  ];
  els.archiveCategories.innerHTML = chips.join("");
  els.archiveCategories.querySelectorAll(".cat-chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.archiveCategory = btn.dataset.cat;
      renderCategoryChips(categories);
      loadArchive();
    });
  });
}

async function loadArchive() {
  const params = new URLSearchParams({
    license: state.archiveLicense,
    category: state.archiveCategory,
    limit: "200",
  });
  if (state.archiveQuery.trim()) params.set("q", state.archiveQuery.trim());

  const res = await fetch(`/api/items?${params.toString()}`);
  const data = await res.json();
  state.archiveItems = data.items || [];

  if (state.archiveItems.length === 0) {
    els.archiveGrid.innerHTML = `<p class="empty-mini">No matching records.</p>`;
    return;
  }

  els.archiveGrid.innerHTML = state.archiveItems
    .map((item) => {
      const isCcBy = item.attribution_required === 1;
      const pillClass = isCcBy ? "pill-ccby" : "pill-cc0";
      const mediaHtml = item.thumbnail_url
        ? `<img src="${safeUrl(item.thumbnail_url)}" alt="${escapeHtml(item.title)}" loading="lazy" />`
        : `<div class="media-fallback">${escapeHtml(item.source_name)}</div>`;
      return `
        <article class="archive-card">
          <div class="archive-card-media">
            ${mediaHtml}
            <span class="pill ${pillClass} archive-card-license">${escapeHtml(item.license_label)}</span>
          </div>
          <div class="archive-card-body">
            <span class="archive-card-cat">${escapeHtml(item.category)}</span>
            <h3 class="archive-card-title">${escapeHtml(item.title)}</h3>
            <p class="archive-card-summary">${escapeHtml(item.summary)}</p>
            <div class="archive-card-footer">
              <span class="archive-card-author" title="${escapeHtml(item.author)}">${escapeHtml(item.author)}</span>
              <a class="archive-card-link" href="${safeUrl(item.source_url)}" target="_blank" rel="noopener noreferrer">Source ↗</a>
            </div>
          </div>
        </article>
      `;
    })
    .join("");
}

function renderUsageCard(entry, isCcBy) {
  const r = entry.record;
  return `
    <div class="usage-card ${isCcBy ? "ccby" : "cc0"}">
      <a class="usage-title" href="${safeUrl(r.source_url)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(r.title)}">${escapeHtml(r.title)}</a>
      <div class="usage-meta" title="${escapeHtml(r.author)}">${escapeHtml(r.author)}</div>
      <div class="usage-badges">
        <span class="pill ${isCcBy ? "pill-ccby" : "pill-cc0"}">${escapeHtml(r.license_label)}</span>
        <span class="micro-badge">step ${entry.firstStep}</span>
        <span class="micro-badge">${escapeHtml(entry.accessType)}</span>
      </div>
    </div>
  `;
}

function renderInspector() {
  const turn = state.turns.find((t) => t.id === state.selectedTurnId);
  if (!turn) {
    els.inspectorSubtitle.textContent = "No turn selected";
    els.metricSteps.textContent = "0";
    els.metricCcBy.textContent = "0";
    els.metricCc0.textContent = "0";
    els.usageCcByList.innerHTML = `<p class="empty-mini">None this turn.</p>`;
    els.usageCc0List.innerHTML = `<p class="empty-mini">None this turn.</p>`;
    els.traceCount.textContent = "0 calls";
    els.traceList.innerHTML = `<p class="empty-mini">No tool calls yet.</p>`;
    return;
  }

  const ccBy = (turn.usageEntries || []).filter((e) => e.record.attribution_required === 1);
  const cc0 = (turn.usageEntries || []).filter((e) => e.record.attribution_required === 0);

  els.inspectorSubtitle.textContent = `Turn ${turn.turnNumber} · ${turn.mode === "live" ? turn.model : "Demo loop"}`;
  els.metricSteps.textContent = String(turn.steps || 0);
  els.metricCcBy.textContent = String(ccBy.length);
  els.metricCc0.textContent = String(cc0.length);

  els.usageCcByList.innerHTML =
    ccBy.length > 0
      ? ccBy.map((e) => renderUsageCard(e, true)).join("")
      : `<p class="empty-mini">None this turn.</p>`;

  els.usageCc0List.innerHTML =
    cc0.length > 0
      ? cc0.map((e) => renderUsageCard(e, false)).join("")
      : `<p class="empty-mini">None this turn.</p>`;

  const trace = turn.trace || [];
  els.traceCount.textContent = `${trace.length} call${trace.length === 1 ? "" : "s"}`;
  els.traceList.innerHTML =
    trace.length > 0
      ? trace
          .map((t) => {
            const dur = t.durationMs !== null && t.durationMs !== undefined ? `${Math.round(t.durationMs)}ms` : "…";
            const summary = t.finished
              ? `<div class="trace-result">
                  <span>→ ${t.recordCount}</span>
                  ${t.ccByCount > 0 ? `<span class="pill pill-ccby">${t.ccByCount} CC-BY</span>` : ""}
                  ${t.cc0Count > 0 ? `<span class="pill pill-cc0">${t.cc0Count} CC-0</span>` : ""}
                </div>`
              : `<div class="trace-result"><span class="thinking-dots">Running</span></div>`;
            return `
              <div class="trace-item">
                <div class="trace-top">
                  <span class="trace-name">${escapeHtml(t.toolName)}</span>
                  <span class="trace-meta">s${t.step} · ${dur}</span>
                </div>
                <div class="trace-args">${escapeHtml(JSON.stringify(t.args))}</div>
                ${summary}
              </div>
            `;
          })
          .join("")
      : `<p class="empty-mini">No tool calls yet.</p>`;
}

function formatSingleCitationText(r) {
  const parts = [
    `"${r.title}" by ${r.author}`,
    r.date_created ? `(${r.date_created})` : "",
    `via ${r.source_name}: ${r.source_url}`,
    `— Licensed under ${r.license_label} (${r.license_url}).`,
    r.changes_note,
  ].filter(Boolean);
  return parts.join(" ");
}

function renderAttributionBlockHtml(turn) {
  if (!turn.finished || turn.error) return "";
  const req = turn.attributions || [];
  if (req.length > 0) {
    const cards = req
      .map((entry, idx) => {
        const r = entry.record;
        const thumbHtml = r.thumbnail_url
          ? `<img class="citation-thumb" src="${safeUrl(r.thumbnail_url)}" alt="${escapeHtml(r.title)}" loading="lazy" onerror="this.remove()" />`
          : "";
        const dateRow = r.date_created
          ? `<dt>Date</dt><dd>${escapeHtml(r.date_created)}</dd>`
          : "";
        return `
          <div class="citation-card">
            ${thumbHtml}
            <div class="citation-content">
              <div class="citation-top">
                <a class="citation-title" href="${safeUrl(r.source_url)}" target="_blank" rel="noopener noreferrer">${idx + 1}. ${escapeHtml(r.title)}</a>
                <a class="citation-license-pill" href="${safeUrl(r.license_url)}" target="_blank" rel="noopener noreferrer" title="View license terms">${escapeHtml(r.license_label)} ↗</a>
              </div>
              <dl class="citation-grid">
                <dt>Author</dt>
                <dd>${escapeHtml(r.author)}</dd>
                <dt>Source</dt>
                <dd><a href="${safeUrl(r.source_url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(r.source_name)}</a></dd>
                ${dateRow}
                <dt>License</dt>
                <dd><a href="${safeUrl(r.license_url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(r.license_url)}</a></dd>
                <dt>Changes</dt>
                <dd>${escapeHtml(r.changes_note)}</dd>
              </dl>
            </div>
          </div>
        `;
      })
      .join("");
    return `
      <section class="attribution-block" aria-label="CC-BY attributions">
        <div class="attribution-block-header">
          <div class="attribution-block-heading">
            <h4 class="attribution-block-label">Sources &amp; Attributions</h4>
            <span class="attribution-count">${req.length} CC-BY</span>
          </div>
          <button type="button" class="copy-btn" data-copy-turn="${turn.id}">Copy citations</button>
        </div>
        <div class="citation-list">${cards}</div>
      </section>
    `;
  }

  const cc0Count = (turn.cc0Consulted || []).length;
  if (cc0Count > 0) {
    return `<div class="no-attribution-note">CC-0 only (${cc0Count} source${cc0Count === 1 ? "" : "s"}) — no attribution required.</div>`;
  }
  return "";
}

function renderMessages() {
  const hasTurns = state.turns.length > 0;
  els.emptyState.classList.toggle("hidden", hasTurns);
  els.clearChatBtn.disabled = state.streaming;

  if (!hasTurns) {
    els.messagesList.innerHTML = "";
    return;
  }

  els.messagesList.innerHTML = state.turns
    .map((turn) => {
      const selectedClass = turn.id === state.selectedTurnId && state.panelOpen ? "selected" : "";
      const bodyHtml = turn.error
        ? `<div class="error-box">${escapeHtml(turn.error)}</div>`
        : turn.modelText
          ? renderMarkdown(turn.modelText)
          : `<span class="thinking-dots">Searching archive</span>`;

      const footerParts = [];
      if (turn.finished && !turn.error) {
        const ccByCount = (turn.attributions || []).length;
        const cc0Count = (turn.cc0Consulted || []).length;
        if (turn.steps) footerParts.push(`${turn.steps} step${turn.steps === 1 ? "" : "s"}`);
        if (ccByCount > 0) footerParts.push(`${ccByCount} CC-BY attributed`);
        if (cc0Count > 0) footerParts.push(`${cc0Count} CC-0`);
      }

      const footerHtml = footerParts.length > 0
        ? `<div class="msg-footer">
            <button type="button" class="msg-footer-meta" data-inspect-turn="${turn.id}">
              ${escapeHtml(footerParts.join(" · "))} · Details
            </button>
          </div>`
        : "";

      return `
        <div class="msg-row user">
          <div class="msg-bubble-user">${escapeHtml(turn.prompt)}</div>
        </div>
        <div class="msg-row assistant">
          <article class="msg-assistant ${selectedClass}">
            <div class="msg-body">${bodyHtml}</div>
            ${renderAttributionBlockHtml(turn)}
            ${footerHtml}
          </article>
        </div>
      `;
    })
    .join("");

  els.messagesList.querySelectorAll("[data-inspect-turn]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.selectedTurnId = Number(btn.dataset.inspectTurn);
      setPanelOpen(true);
      renderMessages();
      renderInspector();
    });
  });

  els.messagesList.querySelectorAll("[data-copy-turn]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const turn = state.turns.find((t) => t.id === Number(btn.dataset.copyTurn));
      if (!turn) return;
      const text = (turn.attributions || [])
        .map((e, idx) => `${idx + 1}. ${formatSingleCitationText(e.record)}`)
        .join("\n\n");
      try {
        await navigator.clipboard.writeText(text);
        const orig = btn.textContent;
        btn.textContent = "Copied!";
        setTimeout(() => {
          btn.textContent = orig;
        }, 1400);
      } catch {
        btn.textContent = "Select & copy";
      }
    });
  });

  els.messagesScroll.scrollTop = els.messagesScroll.scrollHeight;
}

async function sendPrompt(promptText) {
  const prompt = promptText.trim();
  if (!prompt || state.streaming) return;

  state.streaming = true;
  els.sendBtn.disabled = true;
  els.promptInput.value = "";
  els.promptInput.style.height = "auto";

  const turn = {
    id: Date.now(),
    turnNumber: state.turns.length + 1,
    prompt,
    mode: els.modeSelect.value === "demo" ? "demo" : "auto",
    provider: "",
    model: "",
    steps: 0,
    trace: [],
    usageEntries: [],
    modelText: "",
    attributions: [],
    cc0Consulted: [],
    finished: false,
    error: null,
  };

  state.turns.push(turn);
  state.selectedTurnId = turn.id;
  renderMessages();
  renderInspector();

  const historySnapshot = [...state.history];

  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt,
        history: historySnapshot,
        mode: els.modeSelect.value,
      }),
    });

    if (!res.ok || !res.body) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || `HTTP ${res.status}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    const handleSseBlock = (block) => {
      let eventName = "message";
      const dataLines = [];
      for (const line of block.split("\n")) {
        if (line.startsWith("event:")) eventName = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
      }
      if (dataLines.length === 0) return;
      const payload = JSON.parse(dataLines.join("\n"));

      switch (eventName) {
        case "turn_start":
          turn.mode = payload.mode;
          turn.provider = payload.provider;
          turn.model = payload.model;
          break;
        case "step":
          turn.steps = payload.step;
          break;
        case "tool_start":
          turn.trace.push({
            toolCallId: payload.toolCallId,
            toolName: payload.toolName,
            args: payload.args,
            step: payload.step,
            finished: false,
            durationMs: null,
            recordCount: 0,
            ccByCount: 0,
            cc0Count: 0,
          });
          break;
        case "tool_end": {
          const item = turn.trace.find((t) => t.toolCallId === payload.toolCallId);
          if (item) {
            item.finished = true;
            item.durationMs = payload.durationMs;
            item.recordCount = payload.recordCount;
            item.ccByCount = payload.ccByCount;
            item.cc0Count = payload.cc0Count;
          }
          break;
        }
        case "usage_update":
          turn.usageEntries = payload.entries || [];
          break;
        case "text_delta":
          if (!payload.isDeterministicAttribution) {
            turn.modelText += payload.delta;
          }
          break;
        case "attributions":
          turn.attributions = payload.required || [];
          turn.cc0Consulted = payload.cc0Consulted || [];
          break;
        case "done":
          turn.finished = true;
          turn.steps = payload.steps || turn.steps;
          state.history.push({ role: "user", content: prompt });
          state.history.push({ role: "assistant", content: payload.finalText || turn.modelText });
          break;
        case "error":
          turn.error = payload.message || "Unknown error";
          turn.finished = true;
          break;
      }
      renderMessages();
      renderInspector();
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split("\n\n");
      buffer = parts.pop() || "";
      for (const part of parts) {
        if (part.trim()) handleSseBlock(part);
      }
    }
    if (buffer.trim()) handleSseBlock(buffer);
  } catch (err) {
    turn.error = err.message || String(err);
    turn.finished = true;
    renderMessages();
    renderInspector();
  } finally {
    state.streaming = false;
    els.sendBtn.disabled = false;
    els.clearChatBtn.disabled = false;
  }
}

// Event bindings
els.tabs.forEach((tab) => {
  tab.addEventListener("click", () => {
    const view = tab.dataset.view;
    els.tabs.forEach((t) => {
      const active = t === tab;
      t.classList.toggle("active", active);
      t.setAttribute("aria-selected", String(active));
    });
    els.viewChat.classList.toggle("active", view === "chat");
    els.viewArchive.classList.toggle("active", view === "archive");
    if (view === "archive" && state.archiveItems.length === 0) {
      loadArchive();
    }
  });
});

els.panelToggleBtn.addEventListener("click", () => {
  setPanelOpen(!state.panelOpen);
  renderMessages();
});

els.panelCloseBtn.addEventListener("click", () => {
  setPanelOpen(false);
  renderMessages();
});

els.modeSelect.addEventListener("change", updateStatus);

els.chatForm.addEventListener("submit", (e) => {
  e.preventDefault();
  sendPrompt(els.promptInput.value);
});

els.promptInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    sendPrompt(els.promptInput.value);
  }
});

els.promptInput.addEventListener("input", () => {
  els.promptInput.style.height = "auto";
  els.promptInput.style.height = `${Math.min(els.promptInput.scrollHeight, 140)}px`;
});

els.clearChatBtn.addEventListener("click", () => {
  if (state.streaming) return;
  state.history = [];
  state.turns = [];
  state.selectedTurnId = null;
  els.promptInput.value = "";
  els.promptInput.style.height = "auto";
  // Switch back to Chat view if clicked while browsing Archive
  const chatTab = els.tabs.find((t) => t.dataset.view === "chat");
  if (chatTab && !chatTab.classList.contains("active")) {
    chatTab.click();
  }
  renderMessages();
  renderInspector();
  els.promptInput.focus();
});

document.querySelectorAll(".prompt-chip").forEach((chip) => {
  chip.addEventListener("click", () => sendPrompt(chip.dataset.prompt));
});

document.querySelectorAll(".filter-pill").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".filter-pill").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    state.archiveLicense = btn.dataset.license;
    loadArchive();
  });
});

let searchTimer = null;
els.archiveSearch.addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.archiveQuery = els.archiveSearch.value;
    loadArchive();
  }, 180);
});

// Init
setPanelOpen(false);
fetchHealth();
renderMessages();
renderInspector();
