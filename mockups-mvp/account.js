/* Account navigation and local demo tools. No authentication is performed. */
let accountMenuTrigger;
function accountOrganization() {
  return typeof stOrganization === "function" ? stOrganization().name : "Your organization";
}
function accountRender() {
  if (accountMenuTrigger && !accountMenuTrigger.isConnected) accountCloseMenu();
  const footer = document.querySelector(".sidebar-bottom");
  if (footer) footer.innerHTML = `<button class="account-button account-profile" data-action="account" aria-label="Account menu for ${esc(user().name)}" aria-haspopup="menu" aria-expanded="false" aria-controls="account-menu">${avatar(state.viewer)}<span class="account-profile-copy"><strong>${esc(user().name)}</strong><span>${esc(accountOrganization())}</span></span>${ico("chevronD", 13)}</button>`;
  const topbarButton = document.querySelector('.topbar [data-action="account"]');
  if (topbarButton) {
    topbarButton.setAttribute("aria-label", "Open account menu");
    topbarButton.setAttribute("aria-haspopup", "menu");
    topbarButton.setAttribute("aria-expanded", "false");
    topbarButton.setAttribute("aria-controls", "account-menu");
  }
  if (!document.getElementById("account-menu")) {
    const menu = document.createElement("div");
    menu.id = "account-menu";
    menu.className = "account-popover";
    menu.setAttribute("popover", "auto");
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "Account menu");
    menu.addEventListener("click", (event) => {
      if (event.target.closest('[role="menuitem"]')) accountCloseMenu(true);
    });
    menu.addEventListener("keydown", accountMenuKeyboard);
    menu.addEventListener("toggle", (event) => {
      document.querySelectorAll('[data-action="account"]').forEach((button) => {
        button.setAttribute("aria-expanded", String(event.newState === "open" && button === accountMenuTrigger));
      });
      if (event.newState === "closed" && menu.contains(document.activeElement)) accountMenuTrigger?.focus();
    });
    document.body.append(menu);
  }
}
function accountMenuContents() {
  return `<div class="account-menu-heading"><strong>${esc(user().name)}</strong><span>${esc(user().email)}</span></div>${typeof apMenuSwitch === "function" ? apMenuSwitch() : ""}<button role="menuitem" data-action="st-open" data-scope="organization">${ico("settings", 15)}<span>Organization settings</span></button><button role="menuitem" data-action="st-open" data-scope="personal">${ico("user", 15)}<span>Personal preferences</span></button><button role="menuitem" data-action="st-open" data-scope="personal" data-section="yours">${ico("sliders", 15)}<span>Make it yours</span></button>${typeof memSuggestions === "function" ? `<button role="menuitem" data-action="st-open" data-scope="personal" data-section="instructions">${ico("book", 15)}<span>Your instructions</span>${memSuggestions().length ? `<span class="account-badge" aria-label="${memSuggestions().length} ${memSuggestions().length === 1 ? "suggestion" : "suggestions"}">${memSuggestions().length}</span>` : ""}</button>` : ""}<button role="menuitem" data-action="st-open" data-scope="personal" data-section="subscriptions">${ico("sparkles", 15)}<span>Models and subscriptions</span></button><button role="menuitem" data-action="env-account">${ico("cpu", 15)}<span>Your usage</span></button><div class="account-menu-divider" role="separator"></div><button role="menuitem" data-action="account-demo">${ico("code", 15)}<span>Demo tools</span></button>`;
}
function accountPositionMenu() {
  const menu = document.getElementById("account-menu");
  if (!menu?.matches(":popover-open") || !accountMenuTrigger?.isConnected) return;
  const trigger = accountMenuTrigger.getBoundingClientRect();
  const bounds = menu.getBoundingClientRect();
  const above = accountMenuTrigger.closest(".sidebar-bottom");
  const preferredLeft = above ? trigger.left : trigger.right - bounds.width;
  const preferredTop = above ? trigger.top - bounds.height - 8 : trigger.bottom + 8;
  menu.style.left = `${Math.max(8, Math.min(preferredLeft, innerWidth - bounds.width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(preferredTop, innerHeight - bounds.height - 8))}px`;
}
function accountOpenMenu(trigger) {
  const menu = document.getElementById("account-menu");
  if (menu.matches(":popover-open") && accountMenuTrigger === trigger) return accountCloseMenu(true);
  if (menu.matches(":popover-open")) menu.hidePopover();
  accountMenuTrigger = trigger;
  menu.innerHTML = accountMenuContents();
  menu.showPopover({ source: trigger });
  accountPositionMenu();
  menu.querySelector('[role="menuitem"]')?.focus();
}
function accountCloseMenu(restoreFocus = false) {
  const menu = document.getElementById("account-menu");
  if (menu?.matches(":popover-open")) menu.hidePopover();
  if (restoreFocus && accountMenuTrigger?.isConnected) accountMenuTrigger.focus();
}
function accountMenuKeyboard(event) {
  const items = [...event.currentTarget.querySelectorAll('[role="menuitem"], [role="menuitemradio"]')];
  const index = items.indexOf(document.activeElement);
  let next;
  if (event.key === "ArrowDown") next = (index + 1) % items.length;
  if (event.key === "ArrowUp") next = (index - 1 + items.length) % items.length;
  if (event.key === "Home") next = 0;
  if (event.key === "End") next = items.length - 1;
  if (next !== undefined) { event.preventDefault(); items[next].focus(); }
  if (event.key === "Escape") { event.preventDefault(); accountCloseMenu(true); }
  if (event.key === "Tab") accountCloseMenu(true);
}
function accountDemoTools() {
  openDialog("Demo tools", `<p>Explore shared projects and private workspaces as another developer.</p><div class="account-demo-identities">${Object.values(MVP_USERS).map((u) => `<button class="check-option" data-action="switch-user" data-id="${u.id}" aria-label="${esc(u.name)} ${u.id === state.viewer ? "Current developer" : "View their private workspaces"}">${avatar(u.id)}<span>${esc(u.name)}<small>${u.id === state.viewer ? "Current developer" : "View their private workspaces"}</small></span>${u.id === state.viewer ? ico("check", 14) : ""}</button>`).join("")}</div><div class="account-demo-actions"><div><strong>Start over</strong><p>Restore the original sample projects and clear this browser’s demo changes.</p></div><button class="button" data-action="reset">Reset demo…</button></div><p class="meta">Demo identities use local browser data. No account, provider or cloud service is connected.</p>`, '<button class="button primary" data-action="close">Done</button>');
}
function accountResetDialog() {
  openDialog("Reset the demo?", "<p>This clears your demo projects, agent conversations, working files, settings and saved layouts in this browser, for both demo developers. The original samples will be restored.</p><p>You cannot undo this reset.</p>", '<button class="button" data-action="account-demo">Keep my changes</button><button class="button danger" data-action="reset" data-confirm="yes">Reset demo</button>');
}
function accountAction(el) {
  if (el.dataset.action === "account") { accountOpenMenu(el); return true; }
  if (el.dataset.action === "account-demo") { accountDemoTools(); return true; }
  if (el.dataset.action === "reset" && el.dataset.confirm !== "yes") { accountResetDialog(); return true; }
  return false;
}
window.addEventListener("resize", accountPositionMenu);
(window.MVP_FEATURES ||= []).push({ render: accountRender, action: accountAction });
