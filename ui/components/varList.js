// Variable rows + the two panels: "Toàn cục" (shared pool) and "Phiên làm việc".

import { escapeHtml } from '../utils.js';
import { icon } from './icons.js';
import { sharedPool, state } from '../state.js';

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

export function varsCardsHtml(active, isPoolView, localKeys, sharedKeys) {
  const sharedOnly = isPoolView ? [] : (sharedPool()?.vars ?? []).filter((v) => !localKeys.has(v.key));
  const localVars = active?.vars ?? [];
  if (!localVars.length && !sharedOnly.length) {
    return '<div class="empty"><span class="icon-btn">' + icon('key', 20) + '</span><br>Chưa có biến nào. Thêm mới hoặc nhập file .env.</div>';
  }

  // two separate panels: "Toàn cục" (shared) and "Phiên làm việc" (project's own)
  let html = '';
  if (sharedOnly.length) {
    html += '<div class="vars"><div class="vars-title">Toàn cục</div>';
    html += sharedOnly.map((v) => varRowHtml(v, state.selectedKeys.has(v.key), { local: false, override: false })).join('');
    html += '</div>';
  }
  if (localVars.length) {
    html += '<div class="vars"><div class="vars-title muted">Phiên làm việc</div>';
    html += localVars.map((v) => varRowHtml(v, state.selectedKeys.has(v.key), {
      local: true,
      override: !isPoolView && sharedKeys.has(v.key),
    })).join('');
    html += '</div>';
  }
  return html;
}
