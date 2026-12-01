// App state + transitions. Components read `state` / helpers directly;
// main.js registers the render function via onRender() so this module
// stays import-free (no dependency cycles).

export let state = {
  locked: true,
  setup: false,
  error: undefined,
  projects: [],
  activeId: undefined,
  revealKeys: new Set(),
  selectedKeys: new Set(),
  // unlock screen: false = OTP boxes (PIN), true = classic long-password field
  unlockWithPassword: false,
};

let renderFn = () => {};

export function onRender(fn) {
  renderFn = fn;
}

// shallow-patch + re-render (mutations made by UI handlers)
export function patchState(patch) {
  state = { ...state, ...patch };
  renderFn();
}

export function sharedPool() {
  return state.projects.find((p) => p.id === 'shared');
}

export function displayName(p) {
  return p?.shared ? 'Biến dùng chung' : p?.name;
}

export function activeProjectId() {
  return state.projects.some((p) => p.id === state.activeId) ? state.activeId : state.projects[0]?.id;
}

// ---------- state transitions (port of VaultPanel setters) ----------

export function setUnlocked(payload, activeId, error) {
  const requested = activeId ?? state.activeId;
  const next = payload.projects.find((p) => p.id === requested) ?? payload.projects[0];
  const available = new Set(next?.vars.map((v) => v.key) ?? []);
  state = {
    locked: false,
    setup: false,
    error,
    projects: payload.projects,
    activeId: next?.id,
    revealKeys: new Set([...state.revealKeys].filter((k) => available.has(k))),
    selectedKeys: new Set([...state.selectedKeys].filter((k) => available.has(k))),
    unlockWithPassword: state.unlockWithPassword,
  };
  renderFn();
}

export function setLocked(error) {
  state = { locked: true, setup: false, error, projects: [], activeId: undefined, revealKeys: new Set(), selectedKeys: new Set(), unlockWithPassword: state.unlockWithPassword };
  renderFn();
}

export function setSetup(error) {
  state = { locked: true, setup: true, error, projects: [], activeId: undefined, revealKeys: new Set(), selectedKeys: new Set(), unlockWithPassword: state.unlockWithPassword };
  renderFn();
}
