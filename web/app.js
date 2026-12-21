/**
 * Night-Ship Morning Report — read-only local browser reader.
 * Zero backend, zero uploads, zero fixture fallback on invalid JSON.
 * All report strings are rendered with textContent / createElement (XSS-safe).
 */

import {
  formatMarkdownSummary,
  parseReportJson,
  safeExternalUrl,
  summarizeReport,
} from './parser.js';

const CHECK_DESCRIPTIONS = {
  main: 'SonarQube Cloud quality gate on main',
  sonar: 'SonarQube Cloud check on candidate/patch PR',
  ci: 'CI status for candidate/patch SHA',
  preview: 'Optional deployed preview probe',
};

const state = {
  report: null,
  fileName: null,
  error: null,
  activeTab: 'cases',
  selectedCaseId: null,
  caseSearch: '',
  caseScanFilter: 'all',
  caseFindingFilter: 'all',
  caseDecisionFilter: 'all',
  eventActorFilter: 'all',
  eventSearch: '',
  copyFeedback: '',
};

const el = (tag, attrs = {}, children = []) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'className') {
      node.className = v;
    } else if (k === 'text') {
      node.textContent = String(v);
    } else if (k.startsWith('on') && typeof v === 'function') {
      node.addEventListener(k.slice(2).toLowerCase(), v);
    } else {
      node.setAttribute(k, v === true ? '' : String(v));
    }
  }
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
};

function shortSha(sha) {
  return sha ? sha.slice(0, 7) : '—';
}

function formatDuration(seconds) {
  if (seconds < 60) return `${seconds}s`;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  return `${m}m ${s}s`;
}

function formatTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC');
}

function badgeClassForFinding(finding) {
  if (finding === 'clean') return 'badge badge-pass';
  if (finding === 'regression' || finding === 'baseline_failure') return 'badge badge-hold';
  return 'badge badge-warn';
}

function badgeClassForDecision(decision) {
  if (decision === 'clear' || decision === 'ready') return 'badge badge-pass';
  if (decision === 'hold') return 'badge badge-hold';
  return 'badge badge-warn';
}

function badgeClassForCheck(checkState) {
  if (checkState === 'pass') return 'badge badge-pass';
  if (checkState === 'fail') return 'badge badge-hold';
  if (checkState === 'pending' || checkState === 'stale') return 'badge badge-warn';
  return 'badge';
}

function checkSymbol(checkState) {
  if (checkState === 'pass') return '✓';
  if (checkState === 'fail') return '!';
  if (checkState === 'pending') return '◷';
  if (checkState === 'stale') return '↺';
  return '—';
}

function announce(message) {
  const region = document.getElementById('live-region');
  if (region) region.textContent = message;
}

function resetFilters() {
  state.caseSearch = '';
  state.caseScanFilter = 'all';
  state.caseFindingFilter = 'all';
  state.caseDecisionFilter = 'all';
  state.eventActorFilter = 'all';
  state.eventSearch = '';
}

function loadRawJson(rawText, sourceName) {
  const result = parseReportJson(rawText);
  if (!result.ok) {
    // Strictly clear any previously loaded report: never fall back to fixture/stale data.
    state.report = null;
    state.fileName = sourceName;
    state.selectedCaseId = null;
    state.error = {
      sourceName,
      error: result.error,
      path: result.path,
    };
    render();
    announce(`Could not load ${sourceName}. ${result.error} at ${result.path}`);
    return;
  }

  state.error = null;
  state.report = result.value;
  state.fileName = sourceName;
  state.activeTab = 'cases';
  resetFilters();
  const firstRegression = result.value.cases.find((c) => c.finding === 'regression');
  state.selectedCaseId = firstRegression ? firstRegression.id : (result.value.cases[0]?.id ?? null);
  render();
  announce(`Loaded Night-Ship report ${result.value.shift.id} with ${result.value.cases.length} cases.`);
}

function clearReport() {
  state.report = null;
  state.fileName = null;
  state.error = null;
  state.selectedCaseId = null;
  state.copyFeedback = '';
  resetFilters();
  const fileInput = document.getElementById('file-input');
  if (fileInput) fileInput.value = '';
  render();
  announce('Cleared report.');
}

function handleFile(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    loadRawJson(String(reader.result ?? ''), file.name);
  };
  reader.onerror = () => {
    state.report = null;
    state.selectedCaseId = null;
    state.error = {
      sourceName: file.name,
      error: 'Could not read the selected file in this browser.',
      path: '$',
    };
    render();
  };
  reader.readAsText(file);
}

function filteredCases(report) {
  const q = state.caseSearch.trim().toLowerCase();
  return report.cases.filter((c) => {
    if (state.caseScanFilter !== 'all' && c.scan !== state.caseScanFilter) return false;
    if (state.caseFindingFilter !== 'all' && c.finding !== state.caseFindingFilter) return false;
    if (state.caseDecisionFilter !== 'all' && c.decision !== state.caseDecisionFilter) return false;
    if (q) {
      const hay = `${c.id} ${c.jobId} ${c.scan} ${c.intent.orderId} ${c.intent.opId} ${c.finding} ${c.decision} ${c.reason}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function filteredEvents(report) {
  const q = state.eventSearch.trim().toLowerCase();
  return report.events.filter((ev) => {
    if (state.eventActorFilter !== 'all' && ev.actor !== state.eventActorFilter) return false;
    if (q) {
      const hay = `${ev.seq} ${ev.jobId} ${ev.actor} ${ev.kind} ${ev.detail}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderHeaderActions() {
  const container = document.getElementById('topbar-actions');
  if (!container) return;
  container.replaceChildren();

  const fileInput = document.getElementById('file-input');
  const importBtn = el('button', {
    type: 'button',
    className: state.report ? 'btn' : 'btn btn-primary',
    text: state.report ? 'Open another report' : 'Import report.json',
    onClick: () => fileInput?.click(),
  });
  container.appendChild(importBtn);

  if (state.report) {
    const copyBtn = el('button', {
      type: 'button',
      className: 'btn',
      text: state.copyFeedback || 'Copy Markdown',
      onClick: async () => {
        try {
          await navigator.clipboard.writeText(formatMarkdownSummary(state.report));
          state.copyFeedback = 'Copied';
        } catch {
          state.copyFeedback = 'Copy blocked';
        }
        renderHeaderActions();
        setTimeout(() => {
          state.copyFeedback = '';
          renderHeaderActions();
        }, 2000);
      },
    });
    const printBtn = el('button', {
      type: 'button',
      className: 'btn',
      text: 'Print report',
      onClick: () => window.print(),
    });
    const clearBtn = el('button', {
      type: 'button',
      className: 'btn btn-ghost',
      text: 'Clear',
      onClick: clearReport,
    });
    container.appendChild(copyBtn);
    container.appendChild(printBtn);
    container.appendChild(clearBtn);
  }
}

function renderErrorAlert() {
  if (!state.error) return null;
  return el('div', { className: 'alert', role: 'alert' }, [
    el('h2', { className: 'alert-title', text: 'Invalid Night-Ship report' }),
    el('p', { className: 'alert-detail', text: state.error.error }),
    el('div', { className: 'alert-meta' }, [
      el('span', {}, ['File: ', el('code', { className: 'mono', text: state.error.sourceName })]),
      el('span', {}, ['Schema path: ', el('code', { className: 'mono', text: state.error.path })]),
    ]),
    el('p', {
      className: 'privacy-note',
      text: 'No fallback fixture was loaded. Fix the file or import a valid schema v1 report.json.',
    }),
  ]);
}

function renderImportView() {
  const dropzone = el(
    'div',
    {
      className: 'dropzone',
      onDragOver: (e) => {
        e.preventDefault();
        dropzone.classList.add('is-dragover');
      },
      onDragLeave: () => dropzone.classList.remove('is-dragover'),
      onDrop: (e) => {
        e.preventDefault();
        dropzone.classList.remove('is-dragover');
        const file = e.dataTransfer?.files?.[0];
        if (file) handleFile(file);
      },
    },
    [
      el('p', { className: 'dropzone-title', text: 'Drop a report.json file here' }),
      el('p', {
        className: 'dropzone-desc',
        text: 'Validates strictly against Night-Ship schema v1 in read-only mode.',
      }),
      el('button', {
        type: 'button',
        className: 'btn btn-primary',
        text: 'Choose report.json',
        onClick: () => document.getElementById('file-input')?.click(),
      }),
      el('p', {
        className: 'privacy-note',
        text: 'Parsed locally in your browser. Nothing is uploaded or sent to any server.',
      }),
    ],
  );

  const pasteArea = el('textarea', {
    id: 'paste-json',
    className: 'paste-textarea',
    placeholder: '{\n  "schemaVersion": 1,\n  ...\n}',
    'aria-label': 'Paste Night-Ship report JSON',
  });

  const pasteSection = el('details', { className: 'paste-details' }, [
    el('summary', { text: 'Or paste raw JSON directly' }),
    pasteArea,
    el('div', { className: 'paste-actions' }, [
      el('button', {
        type: 'button',
        className: 'btn btn-primary',
        text: 'Validate & open',
        onClick: () => loadRawJson(pasteArea.value, 'pasted-json'),
      }),
    ]),
  ]);

  const hints = el('div', { className: 'hint-list' }, [
    el('h3', { text: 'Repository exports you can open' }),
    el('ul', {}, [
      el('li', {}, [el('code', { className: 'mono', text: 'runs/drill-demo-01/report.json' }), ' — crash-resume drill (4 cases, 2 regressions)']),
      el('li', {}, [el('code', { className: 'mono', text: 'runs/replay-23-sample/report.json' }), ' — deterministic fixture replay (4 cases, 2 regressions)']),
      el('li', {}, [el('code', { className: 'mono', text: 'contracts/fixtures/invalid-missing-sha.json' }), ' — negative test fixture (triggers validation alert)']),
    ]),
  ]);

  return el('section', { className: 'import-shell', 'aria-labelledby': 'import-heading' }, [
    renderErrorAlert(),
    el('h2', { id: 'import-heading', className: 'import-heading', text: 'Open a morning report' }),
    el('p', {
      className: 'import-lead',
      text: 'Inspect overnight release compatibility replays, baseline vs candidate diffs, SonarQube/CI gates, and event timelines without running a backend.',
    }),
    dropzone,
    pasteSection,
    hints,
  ]);
}

function renderVerdictHeadline(report, summary) {
  const { counts } = summary;
  if (counts.total === 0) return 'No replay cases recorded';
  if (counts.regression > 0) {
    const label = counts.regression === 1 ? '1 regression' : `${counts.regression} regressions`;
    return counts.hold > 0 ? `${label} held for checks` : `${label} detected`;
  }
  return `All ${counts.total} replay cases clean`;
}

function renderCaseInspector(c) {
  if (!c) {
    return el('aside', { className: 'panel inspector', 'aria-label': 'Case inspector' }, [
      el('p', { className: 'empty-cell', text: 'Select a case to inspect intent, diffs, and replay steps.' }),
    ]);
  }

  const metricRow = (label, key) => {
    const bVal = c.baseline ? c.baseline[key] : null;
    const candVal = c.candidate ? c.candidate[key] : null;
    const pVal = c.patch ? c.patch[key] : null;
    const candChanged = bVal !== null && candVal !== null && bVal !== candVal;
    const patchRestored = candChanged && pVal !== null && pVal === bVal;

    const fmt = (v) => (v === null || v === undefined ? '—' : String(v));
    return el('tr', {}, [
      el('th', { scope: 'row', text: label }),
      el('td', { className: 'mono', text: fmt(bVal) }),
      el('td', { className: candChanged ? 'mono diff-changed' : 'mono', text: fmt(candVal) }),
      el('td', { className: patchRestored ? 'mono diff-fixed' : 'mono', text: fmt(pVal) }),
    ]);
  };

  const evidenceNode = c.evidence.length === 0
    ? el('p', { className: 'reason-text', text: 'No external evidence links attached to this case.' })
    : el('ul', { className: 'replay-list' }, c.evidence.map((ev) => {
      const href = safeExternalUrl(ev.url);
      if (!href) return el('li', { text: `${ev.label} (non-http link hidden)` });
      return el('li', {}, [el('a', { href, target: '_blank', rel: 'noopener noreferrer', text: ev.label })]);
    }));

  return el('aside', { className: 'panel inspector', 'aria-label': `Details for ${c.id}` }, [
    el('div', { className: 'inspector-header' }, [
      el('h3', { className: 'inspector-title mono', text: c.id }),
      el('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;' }, [
        el('span', { className: badgeClassForFinding(c.finding), text: c.finding }),
        el('span', { className: badgeClassForDecision(c.decision), text: c.decision }),
      ]),
    ]),
    el('p', { className: 'reason-text', text: c.reason }),
    el('div', { className: 'inspector-section' }, [
      el('h4', { text: 'Operation intent' }),
      el('dl', { className: 'intent-grid' }, [
        el('div', {}, [el('dt', { text: 'Order ID' }), el('dd', { className: 'mono', text: c.intent.orderId })]),
        el('div', {}, [el('dt', { text: 'Operation ID' }), el('dd', { className: 'mono', text: c.intent.opId })]),
        el('div', {}, [el('dt', { text: 'Scan / Seed' }), el('dd', { className: 'mono', text: `${c.scan} · ${c.seed}` })]),
        el('div', {}, [el('dt', { text: 'Expected units / effects' }), el('dd', { className: 'mono', text: `${c.intent.units} / ${c.intent.effects}` })]),
        el('div', {}, [el('dt', { text: 'Job ID' }), el('dd', { className: 'mono', text: c.jobId })]),
        c.intent.action
          ? el('div', {}, [el('dt', { text: 'Action' }), el('dd', { className: 'mono', text: c.intent.action })])
          : null,
      ]),
    ]),
    el('div', { className: 'inspector-section' }, [
      el('h4', { text: 'Observation diff' }),
      el('div', { className: 'table-wrap' }, [
        el('table', { className: 'diff-table' }, [
          el('thead', {}, [
            el('tr', {}, [
              el('th', { scope: 'col', text: 'Field' }),
              el('th', { scope: 'col', text: 'Baseline' }),
              el('th', { scope: 'col', text: 'Candidate' }),
              el('th', { scope: 'col', text: 'Patch' }),
            ]),
          ]),
          el('tbody', {}, [
            metricRow('outcome', 'outcome'),
            metricRow('http', 'http'),
            metricRow('units', 'units'),
            metricRow('effects', 'effects'),
            metricRow('attempts', 'attempts'),
          ]),
        ]),
      ]),
    ]),
    el('div', { className: 'inspector-section' }, [
      el('h4', { text: 'Replay steps' }),
      el('ol', { className: 'replay-list' }, c.replay.map((step) => el('li', { text: step }))),
    ]),
    el('div', { className: 'inspector-section' }, [
      el('h4', { text: 'Evidence' }),
      evidenceNode,
    ]),
  ]);
}

function renderCasesTab(report) {
  const scans = ['all', ...new Set(report.cases.map((c) => c.scan))];
  const findings = ['all', ...new Set(report.cases.map((c) => c.finding))];
  const decisions = ['all', ...new Set(report.cases.map((c) => c.decision))];

  const searchInput = el('input', {
    type: 'search',
    className: 'input',
    placeholder: 'Search id, order, op, reason…',
    value: state.caseSearch,
    'aria-label': 'Search cases',
    onInput: (e) => {
      state.caseSearch = e.target.value;
      renderCasesBody(report);
    },
  });

  const makeSelect = (label, options, value, onChange) =>
    el('label', { className: 'filter-field' }, [
      el('span', { text: label }),
      el(
        'select',
        { className: 'select', value, onChange: (e) => { onChange(e.target.value); renderCasesBody(report); } },
        options.map((opt) => el('option', { value: opt, selected: opt === value, text: opt === 'all' ? 'All' : opt })),
      ),
    ]);

  const filterBar = el('div', { className: 'filter-bar' }, [
    searchInput,
    makeSelect('Scan', scans, state.caseScanFilter, (v) => { state.caseScanFilter = v; }),
    makeSelect('Finding', findings, state.caseFindingFilter, (v) => { state.caseFindingFilter = v; }),
    makeSelect('Decision', decisions, state.caseDecisionFilter, (v) => { state.caseDecisionFilter = v; }),
    el('span', { id: 'cases-filter-count', className: 'filter-count tabular' }),
  ]);

  const bodyHost = el('div', { id: 'cases-body-host' });
  const wrap = el('div', { id: 'panel-cases', role: 'tabpanel', 'aria-labelledby': 'tab-cases' }, [filterBar, bodyHost]);
  setTimeout(() => renderCasesBody(report), 0);
  return wrap;
}

function renderCasesBody(report) {
  const host = document.getElementById('cases-body-host');
  const countEl = document.getElementById('cases-filter-count');
  if (!host) return;

  const list = filteredCases(report);
  if (countEl) {
    countEl.textContent = `Showing ${list.length} of ${report.cases.length} cases`;
  }

  if (list.length > 0 && !list.some((c) => c.id === state.selectedCaseId)) {
    state.selectedCaseId = list[0].id;
  }
  const selected = list.find((c) => c.id === state.selectedCaseId) ?? null;

  const rows = list.length === 0
    ? [el('tr', {}, [el('td', { colSpan: '5', className: 'empty-cell', text: 'No cases match the current filters.' })])]
    : list.map((c, idx) => {
      const isSelected = selected?.id === c.id;
      const selectCase = () => {
        state.selectedCaseId = c.id;
        renderCasesBody(report);
      };
      const row = el(
        'tr',
        {
          className: 'case-row',
          'aria-selected': isSelected ? 'true' : 'false',
          onClick: selectCase,
        },
        [
          el('td', {}, [
            el('button', {
              type: 'button',
              className: 'case-id-btn',
              text: c.id,
              'aria-pressed': isSelected ? 'true' : 'false',
              onClick: (e) => {
                e.stopPropagation();
                selectCase();
              },
              onKeyDown: (e) => {
                if (e.key === 'ArrowDown' && idx + 1 < list.length) {
                  e.preventDefault();
                  state.selectedCaseId = list[idx + 1].id;
                  renderCasesBody(report);
                  document.querySelectorAll('.case-id-btn')[idx + 1]?.focus();
                } else if (e.key === 'ArrowUp' && idx > 0) {
                  e.preventDefault();
                  state.selectedCaseId = list[idx - 1].id;
                  renderCasesBody(report);
                  document.querySelectorAll('.case-id-btn')[idx - 1]?.focus();
                }
              },
            }),
            el('span', { className: 'sub-val mono', text: `${c.intent.orderId} · ${c.intent.opId}` }),
          ]),
          el('td', { className: 'mono', text: c.scan }),
          el('td', { className: 'mono' }, [
            c.candidate ? `${c.candidate.http ?? '—'} · u=${c.candidate.units ?? '—'}` : '—',
            el('span', { className: 'sub-val', text: c.candidate ? c.candidate.outcome : 'none' }),
          ]),
          el('td', { className: 'mono' }, [
            c.patch ? `${c.patch.http ?? '—'} · u=${c.patch.units ?? '—'}` : '—',
            el('span', { className: 'sub-val', text: c.patch ? c.patch.outcome : 'no patch' }),
          ]),
          el('td', {}, [
            el('span', { className: badgeClassForFinding(c.finding), text: c.finding }),
            el('span', { className: 'sub-val', text: `decision: ${c.decision}` }),
          ]),
        ],
      );
      return row;
    });

  const tablePanel = el('div', { className: 'panel' }, [
    el('div', { className: 'table-wrap' }, [
      el('table', { 'aria-label': 'Replay cases' }, [
        el('thead', {}, [
          el('tr', {}, [
            el('th', { scope: 'col', text: 'Case' }),
            el('th', { scope: 'col', text: 'Scan' }),
            el('th', { scope: 'col', text: 'Candidate' }),
            el('th', { scope: 'col', text: 'Patch' }),
            el('th', { scope: 'col', text: 'Finding' }),
          ]),
        ]),
        el('tbody', {}, rows),
      ]),
    ]),
  ]);

  host.replaceChildren(
    el('div', { className: 'cases-layout' }, [tablePanel, renderCaseInspector(selected)]),
  );
}

function renderEventsTab(report) {
  const actors = ['all', ...new Set(report.events.map((ev) => ev.actor))];
  const pills = el(
    'div',
    { className: 'actor-pills', role: 'group', 'aria-label': 'Filter events by actor' },
    actors.map((actor) =>
      el('button', {
        type: 'button',
        className: 'pill-btn',
        'aria-pressed': state.eventActorFilter === actor ? 'true' : 'false',
        text: actor === 'all' ? 'All actors' : actor,
        onClick: () => {
          state.eventActorFilter = actor;
          render();
        },
      }),
    ),
  );

  const searchInput = el('input', {
    type: 'search',
    className: 'input',
    placeholder: 'Search event kind or detail…',
    value: state.eventSearch,
    'aria-label': 'Search events',
    onInput: (e) => {
      state.eventSearch = e.target.value;
      renderEventsBody(report);
    },
  });

  const bodyHost = el('div', { id: 'events-body-host' });
  const wrap = el('div', { id: 'panel-events', role: 'tabpanel', 'aria-labelledby': 'tab-events' }, [
    el('div', { className: 'filter-bar' }, [
      searchInput,
      pills,
      el('span', { id: 'events-filter-count', className: 'filter-count tabular' }),
    ]),
    report.eventsTruncated
      ? el('div', {
        className: 'notice notice-warn',
        text: `Showing excerpt of ${report.events.length} events (totalEventCount: ${report.totalEventCount ?? 'unknown'}).`,
      })
      : null,
    bodyHost,
  ]);
  setTimeout(() => renderEventsBody(report), 0);
  return wrap;
}

function renderEventsBody(report) {
  const host = document.getElementById('events-body-host');
  const countEl = document.getElementById('events-filter-count');
  if (!host) return;
  const list = filteredEvents(report);
  if (countEl) countEl.textContent = `Showing ${list.length} of ${report.events.length} events`;

  const rows = list.length === 0
    ? [el('tr', {}, [el('td', { colSpan: '5', className: 'empty-cell', text: 'No events match the current filters.' })])]
    : list.map((ev) =>
      el('tr', { className: ev.kind === 'worker.resumed' ? 'event-row-resumed' : null }, [
        el('td', { className: 'mono', text: String(ev.seq) }),
        el('td', { className: 'mono', text: formatTime(ev.at) }),
        el('td', {}, [el('span', { className: 'badge', text: ev.actor })]),
        el('td', { className: 'mono', text: ev.kind }),
        el('td', { text: ev.detail }),
      ]),
    );

  host.replaceChildren(
    el('div', { className: 'panel' }, [
      el('div', { className: 'table-wrap' }, [
        el('table', { 'aria-label': 'Shift event timeline' }, [
          el('thead', {}, [
            el('tr', {}, [
              el('th', { scope: 'col', text: 'Seq' }),
              el('th', { scope: 'col', text: 'Timestamp' }),
              el('th', { scope: 'col', text: 'Actor' }),
              el('th', { scope: 'col', text: 'Event' }),
              el('th', { scope: 'col', text: 'Detail' }),
            ]),
          ]),
          el('tbody', {}, rows),
        ]),
      ]),
    ]),
  );
}

function renderRawTab(report) {
  return el('div', { id: 'panel-raw', role: 'tabpanel', 'aria-labelledby': 'tab-raw', className: 'panel' }, [
    el('pre', { className: 'raw-pre', text: JSON.stringify(report, null, 2) }),
  ]);
}

function renderReportView(report) {
  const summary = summarizeReport(report);
  const { counts, resumeVerified, skippedCases } = summary;

  const modeBadgeClass = report.mode === 'live' ? 'badge badge-info' : report.mode === 'drill' ? 'badge badge-warn' : 'badge';

  const verdictBand = el('section', { className: 'verdict-band', 'aria-labelledby': 'verdict-heading' }, [
    el('div', { className: 'verdict-top' }, [
      el('span', { className: modeBadgeClass, text: `mode: ${report.mode}` }),
      el('span', { className: report.shift.qualifying ? 'badge badge-pass' : 'badge', text: `qualifying: ${report.shift.qualifying}` }),
      el('span', { className: report.shift.status === 'complete' ? 'badge badge-pass' : 'badge badge-warn', text: `status: ${report.shift.status}` }),
      resumeVerified
        ? el('span', { className: 'badge badge-info', text: `crash-resume verified (${skippedCases} skipped)` })
        : null,
      state.fileName ? el('span', { className: 'mono', style: 'font-size:12px;color:var(--ink-muted);margin-left:auto;', text: state.fileName }) : null,
    ]),
    el('h2', { id: 'verdict-heading', className: 'verdict-headline', text: renderVerdictHeadline(report, summary) }),
    el('p', {
      className: 'verdict-sub',
      text: `${counts.total} cases replayed (${counts.clean} clean, ${counts.regression} regressions, ${counts.patchedPass} with passing local patch). Read-only view of shift ${report.shift.id}.`,
    }),
    el('dl', { className: 'meta-strip' }, [
      el('div', { className: 'meta-item' }, [el('dt', { text: 'Repository' }), el('dd', { className: 'mono', text: report.repo.slug })]),
      el('div', { className: 'meta-item' }, [el('dt', { text: 'Base → Candidate SHA' }), el('dd', { className: 'mono', title: `${report.repo.baseSha} → ${report.repo.candidateSha}`, text: `${shortSha(report.repo.baseSha)} → ${shortSha(report.repo.candidateSha)}` })]),
      el('div', { className: 'meta-item' }, [el('dt', { text: 'Patch SHA' }), el('dd', { className: 'mono', title: report.repo.patchSha ?? 'none', text: report.repo.patchSha ? shortSha(report.repo.patchSha) : 'none' })]),
      el('div', { className: 'meta-item' }, [el('dt', { text: 'Rules version' }), el('dd', { className: 'mono', text: report.repo.rulesVersion })]),
      el('div', { className: 'meta-item' }, [el('dt', { text: 'Elapsed / Interventions' }), el('dd', { className: 'tabular', text: `${formatDuration(report.shift.elapsedSeconds)} / ${report.shift.operatorInterventions}` })]),
      el('div', { className: 'meta-item' }, [el('dt', { text: 'Observed at' }), el('dd', { className: 'mono', text: formatTime(report.shift.observedAt) })]),
    ]),
  ]);

  const modeNotice = report.mode === 'fixture'
    ? el('div', { className: 'notice', text: 'Fixture mode: synthetic local replay export. Fixtures are never marked qualifying.' })
    : report.mode === 'drill'
      ? el('div', { className: 'notice notice-warn', text: 'Drill mode: crash-recovery verification run. Drill exports are never marked qualifying.' })
      : null;

  const checksStrip = el(
    'section',
    { className: 'checks-strip', 'aria-label': 'External check statuses' },
    ['main', 'sonar', 'ci', 'preview'].map((key) => {
      const check = report.checks[key];
      const href = safeExternalUrl(check.url);
      return el('div', { className: 'check-cell' }, [
        el('div', { className: 'check-header' }, [
          el('span', { className: 'check-name mono', text: `checks.${key}` }),
          el('span', { className: badgeClassForCheck(check.state), text: `${checkSymbol(check.state)} ${check.state}` }),
        ]),
        el('p', {
          className: 'check-role',
          text: key === 'preview' ? `${CHECK_DESCRIPTIONS[key]} (required: ${report.previewRequired})` : CHECK_DESCRIPTIONS[key],
        }),
        el('span', { className: 'check-sha mono', title: check.sha ?? '', text: `SHA: ${shortSha(check.sha)}` }),
        href ? el('a', { className: 'check-link', href, target: '_blank', rel: 'noopener noreferrer', text: 'Open check' }) : null,
      ]);
    }),
  );

  const linkItems = [
    ['Pull request', safeExternalUrl(report.links.pr)],
    ['Run log', safeExternalUrl(report.links.log)],
    ['SonarQube Cloud project', safeExternalUrl(report.links.sonarProject)],
  ].filter(([, url]) => Boolean(url));

  const linksRow = linkItems.length > 0
    ? el(
      'nav',
      { className: 'links-row', 'aria-label': 'Report links' },
      linkItems.map(([label, url]) => el('a', { href: url, target: '_blank', rel: 'noopener noreferrer', text: label })),
    )
    : null;

  const tabsDef = [
    ['cases', `Cases (${report.cases.length})`],
    ['events', `Event timeline (${report.events.length})`],
    ['raw', 'Raw JSON'],
  ];

  const tablist = el(
    'div',
    { className: 'tablist', role: 'tablist', 'aria-label': 'Report sections' },
    tabsDef.map(([id, label], idx) =>
      el('button', {
        id: `tab-${id}`,
        type: 'button',
        role: 'tab',
        className: 'tab',
        'aria-selected': state.activeTab === id ? 'true' : 'false',
        'aria-controls': `panel-${id}`,
        tabIndex: state.activeTab === id ? '0' : '-1',
        text: label,
        onClick: () => {
          state.activeTab = id;
          render();
        },
        onKeyDown: (e) => {
          if (e.key === 'ArrowRight') {
            e.preventDefault();
            const next = tabsDef[(idx + 1) % tabsDef.length][0];
            state.activeTab = next;
            render();
            document.getElementById(`tab-${next}`)?.focus();
          } else if (e.key === 'ArrowLeft') {
            e.preventDefault();
            const prev = tabsDef[(idx - 1 + tabsDef.length) % tabsDef.length][0];
            state.activeTab = prev;
            render();
            document.getElementById(`tab-${prev}`)?.focus();
          }
        },
      }),
    ),
  );

  const activePanel = state.activeTab === 'cases'
    ? renderCasesTab(report)
    : state.activeTab === 'events'
      ? renderEventsTab(report)
      : renderRawTab(report);

  return el('div', {}, [verdictBand, modeNotice, checksStrip, linksRow, tablist, activePanel]);
}

function render() {
  renderHeaderActions();
  const main = document.getElementById('main');
  if (!main) return;
  main.replaceChildren(state.report ? renderReportView(state.report) : renderImportView());
}

document.addEventListener('DOMContentLoaded', () => {
  const fileInput = document.getElementById('file-input');
  fileInput?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) handleFile(file);
  });
  render();
});
