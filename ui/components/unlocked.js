// Main layout while unlocked: sidebar + panel (toolbar, vars, export bar).
// Composes <Sidebar /> and <VarList />.

import { escapeHtml } from '../utils.js';
import { icon } from './icons.js';
import { displayName, sharedPool, state } from '../state.js';
import { sidebarHtml } from './sidebar.js';
import { varsCardsHtml } from './varList.js';

export function unlockedHtml() {
  const active = state.projects.find((p) => p.id === state.activeId) ?? state.projects[0];
  const sharedKeys = new Set((sharedPool()?.vars ?? []).map((v) => v.key));
  const localKeys = new Set((active?.vars ?? []).map((v) => v.key));
  const isPoolView = active?.id === 'shared';

  const sidebar = sidebarHtml(sharedPool(), state.projects.filter((p) => !p.shared), active);

  const body = active
    ? varsCardsHtml(active, isPoolView, localKeys, sharedKeys)
    : '<div class="empty">Tạo một dự án để bắt đầu.</div>';

  return `<div class="layout">
    ${sidebar}
    <section class="panel">
      <div class="toolbar">
        <h2>${escapeHtml(displayName(active) ?? 'Env Vault')}</h2>
        <div class="actions">
          <button class="btn secondary" data-cmd="addVar" ${active ? '' : 'disabled'}>${icon('plus', 13)} Thêm biến</button>
          <button class="btn secondary" data-cmd="addGroup" ${active ? '' : 'disabled'}>${icon('folderPlus', 13)} Nhóm mới</button>
          <button class="btn secondary" data-cmd="import" ${active ? '' : 'disabled'}>${icon('download', 13)} Nhập .env</button>
          <button class="btn secondary" data-cmd="backup" ${active ? '' : 'disabled'}>${icon('upload', 13)} Sao lưu</button>
          <button class="icon-btn" data-cmd="changePw" title="Đổi mật khẩu">${icon('key', 15)}</button>
          <button class="icon-btn" data-cmd="lock" title="Khóa kho (Ctrl+L)">${icon('lock', 15)}</button>
        </div>
      </div>
      <div class="vars-scroll">${body}</div>
      <div class="toolbar" style="margin-top:12px">
        <span class="count" id="count">Đã chọn ${state.selectedKeys.size}</span>
        <button class="btn" data-cmd="export" ${state.selectedKeys.size ? '' : 'disabled'}>Xuất mục đã chọn</button>
      </div>
    </section>
  </div>`;
}
