import { moodColorChoices, MOOD_ICON_CHOICES } from "../domain/moods";
import { t } from "../i18n";

type Change = (value: string) => void | Promise<void>;

export function setupGridDropdown(details: HTMLDetailsElement, panel: HTMLElement, columns: number | ((viewportWidth: number) => number)): void {
  const summary = details.querySelector("summary");
  const view = details.ownerDocument.defaultView ?? window;
  let cleanup: (() => void) | undefined;
  const close = (restoreFocus: boolean): void => {
    details.open = false;
    if (restoreFocus) summary?.focus();
  };
  const position = (): void => {
    const trigger = summary?.getBoundingClientRect();
    if (!trigger) return;
    const margin = 12;
    const host = details.closest<HTMLElement>(".view-content, .modal-content");
    const hostBounds = host?.getBoundingClientRect();
    const minLeft = Math.max(margin, (hostBounds?.left ?? 0) + margin);
    const maxRight = Math.min(view.innerWidth - margin, (hostBounds?.right ?? view.innerWidth) - margin);
    const maxWidth = Math.max(180, Math.floor(maxRight - minLeft));
    panel.removeClass("is-positioned");
    panel.setCssProps({
      "--echo-popover-max-height": `${Math.max(160, view.innerHeight - margin * 2)}px`,
      "--echo-popover-max-width": `${maxWidth}px`,
      "--echo-popover-left": "0px",
      "--echo-popover-top": "0px",
    });
    const box = panel.getBoundingClientRect();
    const left = Math.min(Math.max(minLeft, trigger.left), Math.max(minLeft, maxRight - box.width));
    const fitsBelow = trigger.bottom + 6 + box.height <= view.innerHeight - margin;
    const top = fitsBelow ? trigger.bottom + 6 : Math.max(margin, trigger.top - box.height - 6);
    // Obsidian may place a view inside a transformed/contained ancestor. In that
    // case `position: fixed` is resolved from that ancestor instead of the
    // viewport, so compensate for the panel's zero-coordinate viewport offset.
    panel.setCssProps({
      "--echo-popover-left": `${left - box.left}px`,
      "--echo-popover-top": `${top - box.top}px`,
    });
    panel.addClass("is-positioned");
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    const options = Array.from(panel.querySelectorAll<HTMLElement>("button, input[type=color]"));
    const index = options.indexOf(event.target as HTMLElement);
    if (index < 0) return;
    let next = index;
    if (event.key === "ArrowRight") next = Math.min(options.length - 1, index + 1);
    else if (event.key === "ArrowLeft") next = Math.max(0, index - 1);
    else if (event.key === "ArrowDown") next = Math.min(options.length - 1, index + (typeof columns === "function" ? columns(view.innerWidth) : columns));
    else if (event.key === "ArrowUp") next = Math.max(0, index - (typeof columns === "function" ? columns(view.innerWidth) : columns));
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = options.length - 1;
    else return;
    event.preventDefault(); options[next]?.focus();
  };
  details.addEventListener("toggle", () => {
    summary?.setAttribute("aria-expanded", String(details.open));
    cleanup?.(); cleanup = undefined;
    if (!details.open) return;
    const scope = details.closest(".echo-journal") ?? details.ownerDocument.body;
    scope.querySelectorAll<HTMLDetailsElement>("details.echo-journal__grid-dropdown[open]").forEach((peer) => {
      if (peer !== details) peer.open = false;
    });
    view.requestAnimationFrame(() => {
      position();
      const selected = panel.querySelector<HTMLElement>("button.is-selected, .is-selected input")
        ?? panel.querySelector<HTMLElement>("button, input[type=color]");
      selected?.focus();
    });
    const outside = (event: PointerEvent): void => { if (!details.contains(event.target as Node)) close(false); };
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || !details.open) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      close(true);
    };
    const resize = (): void => position();
    const scroll = (): void => position();
    const focusOut = (): void => {
      view.setTimeout(() => {
        if (details.open && !details.contains(details.ownerDocument.activeElement)) close(false);
      }, 0);
    };
    details.ownerDocument.addEventListener("pointerdown", outside, true);
    view.addEventListener("keydown", escape, true);
    details.ownerDocument.addEventListener("keydown", escape, true);
    view.addEventListener("resize", resize);
    view.addEventListener("scroll", scroll, true);
    panel.addEventListener("keydown", onKeyDown);
    details.addEventListener("focusout", focusOut);
    cleanup = () => {
      details.ownerDocument.removeEventListener("pointerdown", outside, true);
      view.removeEventListener("keydown", escape, true);
      details.ownerDocument.removeEventListener("keydown", escape, true);
      view.removeEventListener("resize", resize);
      view.removeEventListener("scroll", scroll, true);
      panel.removeEventListener("keydown", onKeyDown);
      details.removeEventListener("focusout", focusOut);
    };
  });
}

export function createMoodIconPicker(parent: HTMLElement, current: string, onChange: Change): HTMLDetailsElement {
  const details = parent.createEl("details", { cls: "echo-journal__grid-dropdown echo-journal__icon-dropdown" });
  const summary = details.createEl("summary", { attr: { "aria-label": t("picker.iconCurrent", { icon: current }), "aria-expanded": "false" } });
  const selectedIcon = summary.createSpan({ text: current, cls: "echo-journal__selected-icon", attr: { "aria-hidden": "true" } });
  const grid = details.createDiv({ cls: "echo-journal__dropdown-panel echo-journal__icon-options", attr: { role: "listbox", "aria-label": t("picker.iconGroup") } });
  const buttons: HTMLButtonElement[] = [];
  for (const icon of MOOD_ICON_CHOICES) {
    const button = grid.createEl("button", {
      text: icon,
      cls: `echo-journal__icon-option${icon === current ? " is-selected" : ""}`,
      attr: { type: "button", role: "option", "aria-label": t("picker.chooseIcon", { icon }), "aria-selected": String(icon === current) },
    });
    button.addEventListener("click", () => {
      for (const candidate of buttons) {
        const selected = candidate === button;
        candidate.toggleClass("is-selected", selected);
        candidate.setAttribute("aria-selected", String(selected));
      }
      selectedIcon.setText(icon);
      summary.setAttribute("aria-label", t("picker.iconCurrent", { icon }));
      details.open = false;
      summary.focus();
      void onChange(icon);
    });
    buttons.push(button);
  }
  setupGridDropdown(details, grid, (viewportWidth) => viewportWidth <= 480 ? 4 : 6);
  return details;
}

export function createMoodColorPicker(parent: HTMLElement, current: string, onChange: Change): HTMLDetailsElement {
  const details = parent.createEl("details", { cls: "echo-journal__grid-dropdown echo-journal__color-dropdown" });
  const summary = details.createEl("summary", { attr: { "aria-label": t("picker.colorOpen"), "aria-expanded": "false" } });
  const selectedSwatch = summary.createSpan({ cls: "echo-journal__selected-color", attr: { "aria-hidden": "true" } });
  selectedSwatch.style.backgroundColor = current;
  const choices = details.createDiv({ cls: "echo-journal__dropdown-panel echo-journal__color-options", attr: { role: "group", "aria-label": t("picker.colorGroup") } });
  const colorChoices = moodColorChoices();
  const buttons: HTMLButtonElement[] = [];
  let customLabel: HTMLLabelElement;
  const select = (value: string): void => {
    for (const button of buttons) {
      const selected = button.dataset.color === value;
      button.toggleClass("is-selected", selected);
      button.setAttribute("aria-pressed", String(selected));
    }
    const preset = colorChoices.find((color) => color.value === value);
    selectedSwatch.style.backgroundColor = value;
    summary.setAttribute("aria-label", t("picker.colorCurrent", { color: preset?.label ?? t("picker.custom") }));
    customLabel?.toggleClass("is-selected", !preset);
  };
  for (const color of colorChoices) {
    const button = choices.createEl("button", {
      cls: `echo-journal__color-choice${color.value === current ? " is-selected" : ""}`,
      attr: { type: "button", title: color.label, "aria-label": color.label, "aria-pressed": String(color.value === current) },
    });
    button.dataset.color = color.value;
    const swatch = button.createSpan({ cls: "echo-journal__color-swatch", attr: { "aria-hidden": "true" } });
    swatch.style.backgroundColor = color.value;
    button.addEventListener("click", () => { select(color.value); details.open = false; summary.focus(); void onChange(color.value); });
    buttons.push(button);
  }
  customLabel = choices.createEl("label", { cls: `echo-journal__custom-color-option${colorChoices.some((color) => color.value === current) ? "" : " is-selected"}` });
  const customSwatch = customLabel.createSpan({ cls: "echo-journal__color-swatch", attr: { "aria-hidden": "true" } });
  customSwatch.style.backgroundColor = current;
  customLabel.createSpan({ text: t("picker.custom") });
  const custom = customLabel.createEl("input", { type: "color", value: current, attr: { "aria-label": t("picker.customColor") } });
  custom.addEventListener("input", () => { select(custom.value); customSwatch.style.backgroundColor = custom.value; });
  custom.addEventListener("change", () => { void onChange(custom.value); details.open = false; summary.focus(); });
  setupGridDropdown(details, choices, (viewportWidth) => viewportWidth <= 480 ? 4 : 6);
  return details;
}
