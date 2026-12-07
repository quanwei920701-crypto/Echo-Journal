import { Notice, setIcon, type App } from "obsidian";
import type { SourceRoute } from "../domain/models";
import type { EchoJournalPluginApi } from "../plugin-api";
import { ECHO_VIEW, HABIT_VIEW, HOME_VIEW, REPORT_VIEW } from "./view-constants";
import { t } from "../i18n";

export function clear(element: HTMLElement): void {
  element.empty();
  element.addClass("echo-journal");
}

export function pageHeader(parent: HTMLElement, title: string, subtitle?: string): HTMLElement {
  const header = parent.createDiv({ cls: "echo-journal__page-header" });
  const titleGroup = header.createDiv({ cls: "echo-journal__page-title-group" });
  titleGroup.createEl("h1", { text: title, attr: { tabindex: "-1" } });
  if (subtitle) {
    titleGroup.createEl("p", { text: subtitle, cls: "echo-journal__muted echo-journal__page-subtitle" });
  }
  return header;
}

export function nav(parent: HTMLElement, plugin: EchoJournalPluginApi, active: string): void {
  const container = parent.createEl("nav", { cls: "echo-journal__nav", attr: { "aria-label": t("nav.main") } });
  if (plugin.canGoBack()) {
    const back = container.createEl("button", {
      cls: "echo-journal__back",
      attr: { type: "button", "aria-label": t("nav.back"), title: t("nav.back") },
    });
    const backIcon = back.createSpan({ cls: "echo-journal__btn-icon", attr: { "aria-hidden": "true" } });
    setIcon(backIcon, "arrow-left");
    back.createSpan({ text: t("nav.back"), cls: "echo-journal__back-label" });
    back.addEventListener("click", () => void plugin.goBack());
  }
  const items: Array<[string, string, () => Promise<void>]> = [
    [HOME_VIEW, t("nav.home"), () => plugin.openHome()],
    [ECHO_VIEW, t("nav.echo"), () => plugin.openEcho()],
    [REPORT_VIEW, t("nav.report"), () => plugin.openReport()],
    [HABIT_VIEW, t("nav.habits"), () => plugin.openHabitStats()],
  ];
  for (const [id, label, action] of items) {
    const isActive = id === active;
    const button = container.createEl("button", {
      text: label,
      cls: isActive ? "is-active" : "",
      attr: { type: "button" },
    });
    if (isActive) button.setAttribute("aria-current", "page");
    button.addEventListener("click", () => void action());
  }
  const settings = container.createEl("button", {
    cls: "echo-journal__settings-link",
    attr: { type: "button", "aria-label": t("nav.settings"), title: t("nav.settings") },
  });
  const settingsIcon = settings.createSpan({ cls: "echo-journal__btn-icon", attr: { "aria-hidden": "true" } });
  setIcon(settingsIcon, "settings");
  settings.createSpan({ text: t("nav.settings"), cls: "echo-journal__settings-label" });
  settings.addEventListener("click", () => openPluginSettings(plugin));
}

interface AppWithSettings extends App {
  setting: { open(): void; openTabById(id: string): void };
}

export function openPluginSettings(plugin: EchoJournalPluginApi): void {
  const app = plugin.app as AppWithSettings;
  app.setting.open(); app.setting.openTabById(plugin.manifest.id);
}

export function actionButton(parent: HTMLElement, text: string, action: () => void | Promise<void>, primary = false): HTMLButtonElement {
  const button = parent.createEl("button", {
    text,
    cls: primary ? "mod-cta" : "",
    attr: { type: "button" },
  });
  button.addEventListener("click", () => void action());
  return button;
}

export function iconButton(parent: HTMLElement, icon: string, label: string, action: () => void | Promise<void>): HTMLButtonElement {
  const button = parent.createEl("button", {
    cls: "echo-journal__icon-button",
    attr: { type: "button", "aria-label": label, title: label },
  });
  setIcon(button, icon);
  button.addEventListener("click", () => void action());
  return button;
}

export function sourceRoute(type: SourceRoute["type"], state: Record<string, unknown>, scrollTop: number): SourceRoute {
  return { type, state, scrollTop };
}

export async function restoreSource(plugin: EchoJournalPluginApi, source: SourceRoute | undefined): Promise<void> {
  if (!source) return plugin.openHome();
  if (source.type === HOME_VIEW) await plugin.openHome(source.state);
  else if (source.type === ECHO_VIEW) await plugin.openEcho(source.state);
  else if (source.type === REPORT_VIEW) await plugin.openReport(source.state);
  else if (source.type === HABIT_VIEW) await plugin.openHabitStats(source.state);
  window.setTimeout(() => {
    const view = plugin.app.workspace.getLeavesOfType(source.type)[0]?.view as { contentEl?: HTMLElement } | undefined;
    if (view?.contentEl) view.contentEl.scrollTop = source.scrollTop;
  }, 0);
}

export function showError(error: unknown, context: string): void {
  const message = error instanceof Error ? error.message : String(error);
  new Notice(`${context}：${message}`, 7000);
}

export function summary(text: string, length: number): string {
  const plain = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[#>*_`~-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!plain) return t("common.noBody");
  return plain.length > length ? `${plain.slice(0, length)}…` : plain;
}

export function renderHabitResults(
  parent: HTMLElement,
  done: string[],
  notDone: string[],
  snapshots: string[],
  mini: string[] = [],
): void {
  if (!done.length && !notDone.length) return;
  const miniSet = new Set(mini);
  const labels = new Map(snapshots.map((item) => {
    const separator = item.indexOf(":");
    return separator < 0 ? [item, item] : [item.slice(0, separator), item.slice(separator + 1)];
  }));
  const section = parent.createDiv({ cls: "echo-journal__habit-results" });
  section.createEl("h3", { text: t("entry.habitCheckIn") });
  const badges = section.createDiv({ cls: "echo-journal__habit-badges", attr: { "aria-label": t("entry.habitResults") } });
  for (const id of done) {
    const isMini = miniSet.has(id);
    badges.createSpan({
      text: t(isMini ? "entry.miniDoneBadge" : "entry.doneBadge", { label: labels.get(id) ?? id }),
      cls: `echo-journal__habit-badge ${isMini ? "is-mini" : "is-done"}`,
    });
  }
  for (const id of notDone) {
    badges.createSpan({
      text: t("entry.notDoneBadge", { label: labels.get(id) ?? id }),
      cls: "echo-journal__habit-badge is-not-done",
    });
  }
}
