// Variable rows + panels. Every named group renders as its own panel;
// "Toàn cục" / "Phiên làm việc" hold the ungrouped vars. Group titles show
// the note in a hover tooltip and carry an edit button.

import { escapeHtml } from '../utils.js';
import { icon } from './icons.js';
import { sharedPool, state } from '../state.js';

// Splits vars into loose ones + named groups, both in first-appearance order.
export function groupVars(vars) {
  const ungrouped = [];
  const groups = [];
  for (const v of vars) {
    if (!v.group) { ungrouped.push(v); continue; }
    let g = groups.find((x) => x.name === v.group);
    if (!g) { g = { name: v.group, vars: [] }; groups.push(g); }
    g.vars.push(v);
  }
  return { ungrouped, groups };
}

export function varRowHtml(v, checked, flags) {
  const masked = v.secret && !state.revealKeys.has(v.key);
  // ghost elements keep the row grid aligned: same size, invisible, non-clickable
  const del = flags.local
    ? `<button class="icon-btn danger-hover" data-cmd="removeVar" data-key="${escapeHtml(v.key)}" title="Xóa">${icon('trash', 13)}</button>`
    : '<span class="icon-btn ghost">' + icon('trash', 13) + '</span>';
  const eye = v.secret
    ? `<button class="pw-eye" data-cmd="reveal" data-key="${escapeHtml(v.key)}" title="${masked ? 'Hiện' : 'Ẩn'} giá trị">${icon(masked ? 'eye' : 'eyeOff', 14)}</button>`
    : '<span class="pw-eye ghost">' + icon('eye', 14) + '</span>';
  const editTitle = !flags.local ? 'Ghi đè bằng giá trị cục bộ' : 'Sửa';
  return `<div class="var-row">
    <input type="checkbox" data-key="${escapeHtml(v.key)}" ${checked ? 'checked' : ''} title="Chọn để xuất" />
    <input class="vkey-input" readonly value="${escapeHtml(v.key)}" title="Tên biến" />
    <div class="vval-wrap">
      <input class="vval-input${masked ? ' masked' : ''}" readonly value="${escapeHtml(masked ? '••••••••' : v.value)}" title="${masked ? 'Giá trị đang ẩn' : 'Giá trị'}" />
      ${eye}
    </div>
    <button class="icon-btn" data-cmd="copyVar" data-key="${escapeHtml(v.key)}" title="Copy giá trị">${icon('copy', 13)}</button>
    <button class="icon-btn" data-cmd="editVar" data-key="${escapeHtml(v.key)}" title="${editTitle}">${icon('pencil', 13)}</button>
    ${del}
  </div>`;
}

function rowsHtml(vars, local) {
  return vars.map((v) => varRowHtml(v, state.selectedKeys.has(v.key), { local })).join('');
}

function groupTitleHtml(name, note, projectId) {
  const tip = note
    ? `<span class="note-tip" data-note="${escapeHtml(note)}" tabindex="0" aria-label="Ghi chú nhóm">${icon('info', 13)}</span>`
    : '';
  const edit = `<button class="icon-btn" data-cmd="editGroup" data-key="${escapeHtml(name)}" data-project="${escapeHtml(projectId)}" title="Sửa nhóm">${icon('pencil', 12)}</button>`;
  return `<div class="vars-title group-title">${icon('folder', 13)}<span>${escapeHtml(name)}</span>${tip}${edit}</div>`;
}

// ungrouped vars go in the titled panel, then one panel per group
function projectPanels(title, mutedTitle, vars, groups, local, projectId) {
  const { ungrouped, groups: implicit } = groupVars(vars);
  const defined = new Map((groups ?? []).map((g) => [g.name, g]));
  const names = [...new Set([...defined.keys(), ...implicit.map((g) => g.name)])];
  const varsByName = new Map(implicit.map((g) => [g.name, g.vars]));
  let html = '';
  if (ungrouped.length) {
    html += `<div class="vars"><div class="vars-title${mutedTitle ? ' muted' : ''}">${title}</div>${rowsHtml(ungrouped, local)}</div>`;
  }
  for (const name of names) {
    const gvars = varsByName.get(name) ?? [];
    html += `<div class="vars">${groupTitleHtml(name, defined.get(name)?.note, projectId)}${
      gvars.length ? rowsHtml(gvars, local) : '<div class="empty" style="padding:10px 0">Chưa có biến trong nhóm này.</div>'
    }</div>`;
  }
  return html;
}

export function varsCardsHtml(active, isPoolView, localKeys, sharedKeys) {
  const pool = sharedPool();
  const sharedOnly = isPoolView ? [] : (pool?.vars ?? []).filter((v) => !localKeys.has(v.key));
  const localVars = active?.vars ?? [];
  const sharedGroups = isPoolView ? [] : (pool?.groups ?? []);
  const localGroups = active?.groups ?? [];
  if (!localVars.length && !sharedOnly.length && !localGroups.length && !sharedGroups.length) {
    return '<div class="empty"><span class="icon-btn">' + icon('key', 20) + '</span><br>Chưa có biến nào. Thêm mới hoặc nhập file .env.</div>';
  }

  let html = '';
  if (sharedOnly.length || sharedGroups.length) {
    html += projectPanels('Toàn cục', false, sharedOnly, sharedGroups, false, pool?.id ?? 'shared');
  }
  if (localVars.length || localGroups.length) {
    html += projectPanels('Phiên làm việc', true, localVars, localGroups, true, active.id);
  }
  return html;
}
