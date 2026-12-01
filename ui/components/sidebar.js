// Sidebar: shared pool on top, project list below.

import { escapeHtml } from '../utils.js';
import { icon } from './icons.js';
import { displayName } from '../state.js';

export function projItemHtml(p, active) {
  const actions = p.shared
    ? ''
    : `<span class="proj-actions">
        <button class="icon-btn" data-cmd="renameProject" data-key="${escapeHtml(p.id)}" title="Đổi tên dự án">${icon('pencil', 13)}</button>
        <button class="icon-btn danger-hover" data-cmd="removeProject" data-key="${escapeHtml(p.id)}" title="Xóa dự án">${icon('trash', 13)}</button>
      </span>`;
  return `<div class="proj-item ${active ? 'active' : ''}" data-cmd="selectProject" data-key="${escapeHtml(p.id)}">
    <span class="proj-name">${escapeHtml(displayName(p))}</span>
    <span class="proj-sub">${p.vars.length}</span>
    ${actions}
  </div>`;
}

export function sidebarHtml(shared, others, active) {
  return `<aside class="sidebar">
    <div class="side-label">Dùng chung</div>
    <div class="proj-list">${shared ? projItemHtml(shared, !!active && shared.id === active.id) : ''}</div>
    <div class="side-label with-add"><span>Dự án</span><button class="icon-btn" data-cmd="addProject" title="Dự án mới">${icon('plus', 14)}</button></div>
    <div class="proj-list grow">${others.map((p) => projItemHtml(p, !!active && p.id === active.id)).join('')}</div>
  </aside>`;
}
