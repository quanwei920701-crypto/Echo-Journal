import { MarkdownView, Notice, Platform, type TFile } from "obsidian";
import { checkableHabitsOn } from "../domain/habits";
import { compareDates, fullDate, isLocalDate, addDays, todayLocal } from "../domain/date";
import { journalDateFromBasename } from "../domain/journal-integrity";
import { sortedMoods } from "../domain/moods";
import { dailyPromptForDate } from "../domain/prompts";
import type { LocalDate, MoodId, SourceRoute } from "../domain/models";
import type { EchoJournalPluginApi } from "../plugin-api";
import { DuplicateJournalDateError } from "./journal-service";
import { ChangeEntryDateModal } from "../views/modals";
import { t } from "../i18n";

interface DraftUiState {
  date: LocalDate;
  mood?: MoodId;
  checked: Set<string>;
  mini: Set<string>;
  source?: SourceRoute;
  hydrated?: boolean;
  promptOffset?: number;
  promptHidden?: boolean;
}

export class EditorControlsService {
  private readonly drafts = new Map<string, DraftUiState>();
  private editorViewCleanup: (() => void) | undefined;
  private mobileDockCleanup: (() => void) | undefined;
  private refreshSequence = 0;
  private disposed = false;

  constructor(private readonly plugin: EchoJournalPluginApi) {}

  start(): void {
    this.plugin.registerEvent(this.plugin.app.workspace.on("active-leaf-change", () => void this.refresh()));
    this.plugin.registerEvent(this.plugin.app.workspace.on("file-open", () => void this.refresh()));
    this.plugin.registerEvent(this.plugin.app.metadataCache.on("changed", (file) => {
      if (file === this.plugin.app.workspace.getActiveFile()) void this.refresh(false);
    }));
    this.plugin.app.workspace.onLayoutReady(() => void this.refresh());
  }

  setSession(path: string, date: LocalDate, source: SourceRoute | undefined): void {
    const state = this.drafts.get(path) ?? { date, checked: new Set<string>(), mini: new Set<string>() };
    state.date = date;
    state.source = source;
    this.drafts.set(path, state);
  }

  async onEntryDateChanged(
    oldPath: string,
    newPath: string,
    targetDate: LocalDate,
    mergedHabitsDone: readonly string[],
    mergedHabitsMini: readonly string[],
  ): Promise<void> {
    const existing = this.drafts.get(oldPath) ?? this.drafts.get(newPath);
    if (oldPath !== newPath) {
      this.drafts.delete(oldPath);
    }
    const state: DraftUiState = existing ?? { date: targetDate, checked: new Set<string>(), mini: new Set<string>() };
    state.date = targetDate;
    const mergedMiniSet = new Set(mergedHabitsMini);
    for (const id of mergedHabitsDone) {
      state.checked.add(id);
      if (mergedMiniSet.has(id)) {
        if (!state.mini.has(id)) state.mini.add(id);
      } else {
        state.mini.delete(id);
      }
    }
    state.hydrated = true;
    this.drafts.set(newPath, state);
    await this.refresh(true);
  }

  dispose(): void {
    this.disposed = true;
    this.editorViewCleanup?.();
    this.editorViewCleanup = undefined;
    this.mobileDockCleanup?.();
    this.mobileDockCleanup = undefined;
    document.querySelectorAll(".echo-journal-editor-controls").forEach((element) => element.remove());
    document.querySelectorAll(".echo-journal-editor-view, .echo-journal-mobile-editor-view").forEach((element) => {
      element.classList.remove("echo-journal-editor-view", "echo-journal-mobile-editor-view");
    });
    this.drafts.clear();
  }

  private unmountFromView(view: MarkdownView): void {
    this.editorViewCleanup?.();
    this.editorViewCleanup = undefined;
    this.mobileDockCleanup?.();
    this.mobileDockCleanup = undefined;
    view.contentEl.querySelectorAll(".echo-journal-editor-controls").forEach((element) => element.remove());
    view.contentEl.classList.remove("echo-journal-editor-view", "echo-journal-mobile-editor-view");
  }

  async refresh(rebuild = true): Promise<void> {
    if (this.disposed) return;
    const sequence = ++this.refreshSequence;
    const view = this.plugin.app.workspace.getActiveViewOfType(MarkdownView);
    const file = view?.file;
    if (!view || !file || !this.plugin.journals.isJournalPath(file.path)) {
      if (view && view.contentEl.querySelector(".echo-journal-editor-controls")) {
        this.unmountFromView(view);
      }
      return;
    }
    const hintDate = this.drafts.get(file.path)?.date ?? journalDateFromBasename(file.basename) ?? undefined;
    const observedDate = await this.readDate(file, hintDate);
    if (this.disposed || sequence !== this.refreshSequence || view.file !== file) return;
    const expectedDate = hintDate ?? observedDate;
    if (!expectedDate) return;
    const existing = view.contentEl.querySelector<HTMLElement>(".echo-journal-editor-controls");
    if (existing && !rebuild) return;
    let yesterdayDoneIds: ReadonlySet<string> | null = null;
    if (expectedDate === todayLocal()) {
      const yesterday = await this.plugin.journals.entryByDate(addDays(expectedDate, -1)).catch(() => null);
      if (this.disposed || sequence !== this.refreshSequence || view.file !== file) return;
      yesterdayDoneIds = new Set(yesterday?.frontmatter.habits_done ?? []);
    }
    this.unmountFromView(view);
    this.mount(view, file, expectedDate, observedDate, yesterdayDoneIds);
  }

  private async readDate(file: TFile, expectedDate?: LocalDate): Promise<LocalDate | null> {
    const raw = this.plugin.app.metadataCache.getFileCache(file)?.frontmatter;
    if (typeof raw?.journal_date === "string" && isLocalDate(raw.journal_date)) {
      if (!expectedDate || raw.journal_date === expectedDate) return raw.journal_date;
    }
    const content = await this.plugin.app.vault.read(file);
    const value = /^journal_date:\s*["']?([0-9]{4}-[0-9]{2}-[0-9]{2})["']?\s*$/m.exec(content)?.[1];
    return value && isLocalDate(value) ? value : null;
  }

  private mount(
    view: MarkdownView,
    file: TFile,
    date: LocalDate,
    observedDate: LocalDate | null,
    yesterdayDoneIds: ReadonlySet<string> | null,
  ): void {
    const raw = this.plugin.app.metadataCache.getFileCache(file)?.frontmatter;
    const initialMood = typeof raw?.mood_id === "string" ? raw.mood_id as MoodId : undefined;
    const initialDone = Array.isArray(raw?.habits_done) ? raw.habits_done.filter((id): id is string => typeof id === "string") : [];
    const initialMini = Array.isArray(raw?.habits_mini) ? raw.habits_mini.filter((id): id is string => typeof id === "string") : [];
    const state = this.drafts.get(file.path) ?? { date, checked: new Set<string>(), mini: new Set<string>() };
    // setSession() is called before the editor is mounted. Hydrate that session
    // exactly once from disk so opening a record-only file preserves historical
    // check-ins when it is later upgraded to a full journal entry.
    if (!state.hydrated) {
      state.mood = state.mood ?? initialMood;
      state.checked = new Set(initialDone);
      state.mini = new Set(initialMini.filter((id) => state.checked.has(id)));
      state.hydrated = true;
    }
    this.drafts.set(file.path, state);
    const panel = createEl("section");
    panel.className = "echo-journal echo-journal-editor-controls";
    panel.setAttribute("aria-label", t("editor.panelLabel"));
    const header = panel.createDiv({ cls: "echo-journal__editor-header" });
    const titleGroup = header.createDiv({ cls: "echo-journal__editor-title-group" });
    titleGroup.createEl("strong", { text: fullDate(date) });
    const isToday = date === todayLocal();
    titleGroup.createSpan({
      text: isToday ? t("editor.badgeToday") : t("editor.badgeBackfill"),
      cls: `echo-journal__editor-date-badge ${isToday ? "is-today" : "is-backfill"}`,
    });
    const changeDateBtn = titleGroup.createEl("button", {
      text: t("entry.changeDate"),
      cls: "echo-journal__editor-change-date-btn",
      attr: { type: "button" },
    });
    changeDateBtn.disabled = observedDate !== date;
    changeDateBtn.addEventListener("click", () => {
      new ChangeEntryDateModal(this.plugin, file, date, { view }).open();
    });
    const mobileToggle = header.createEl("button", {
      text: t("editor.collapseMood"),
      cls: "echo-journal__editor-mobile-toggle",
      attr: { type: "button", "aria-expanded": "true", "aria-controls": `echo-journal-options-${date}` },
    });

    const body = panel.createDiv({ cls: "echo-journal__editor-body" });

    if (this.plugin.settings.dailyPromptEnabled !== false && !state.promptHidden) {
      const promptBar = body.createDiv({ cls: "echo-journal__prompt-bar", attr: { role: "note", "aria-label": t("editor.promptLabel") } });
      const promptText = promptBar.createSpan({
        text: dailyPromptForDate(date, state.promptOffset ?? 0),
        cls: "echo-journal__prompt-text",
      });
      const promptActions = promptBar.createDiv({ cls: "echo-journal__prompt-actions" });
      const nextPrompt = promptActions.createEl("button", {
        text: t("editor.promptNext"),
        cls: "echo-journal__prompt-button",
        attr: { type: "button" },
      });
      nextPrompt.addEventListener("click", () => {
        state.promptOffset = (state.promptOffset ?? 0) + 1;
        promptText.setText(dailyPromptForDate(date, state.promptOffset));
      });
      const hidePrompt = promptActions.createEl("button", {
        text: "×",
        cls: "echo-journal__prompt-button is-dismiss",
        attr: { type: "button", "aria-label": t("editor.promptHide"), title: t("editor.promptHide") },
      });
      hidePrompt.addEventListener("click", () => {
        state.promptHidden = true;
        promptBar.remove();
      });
    }

    const moodOptional = this.plugin.settings.allowSaveWithoutMood === true;
    const moodField = body.createEl("fieldset", { cls: "echo-journal__mood-field", attr: { id: `echo-journal-options-${date}` } });
    moodField.tabIndex = -1;
    moodField.createEl("legend", { text: moodOptional ? t("editor.moodOptional") : t("editor.moodRequired") });
    const moodGrid = moodField.createDiv({ cls: "echo-journal__mood-grid" });
    const moodItems: Array<{ label: HTMLLabelElement; input: HTMLInputElement }> = [];
    const syncMoodSelection = (): void => {
      for (const item of moodItems) {
        item.label.classList.toggle("is-checked", item.input.checked);
      }
    };
    for (const mood of sortedMoods(this.plugin.settings.moodAppearance)) {
      const label = moodGrid.createEl("label");
      const input = label.createEl("input", { type: "radio", attr: { name: `echo-mood-${file.path}`, value: mood.id } });
      input.checked = state.mood === mood.id;
      moodItems.push({ label, input });
      input.addEventListener("change", () => {
        state.mood = mood.id;
        syncMoodSelection();
        error.setText("");
        mobileToggle.setText(t("editor.selectedMood", { mood: mood.label }));
      });
      label.createSpan({ text: `${mood.icon} ${mood.label}` });
    }
    syncMoodSelection();
    const error = body.createDiv({ cls: "echo-journal__field-error", attr: { role: "alert", "aria-live": "assertive" } });
    if (observedDate !== date) {
      error.setText(t("editor.dateConflict", { expected: date, actual: observedDate ?? t("error.missingOrInvalid") }));
    }
    const existingHabitIds = new Set<string>([
      ...initialDone,
      ...(Array.isArray(raw?.habits_not_done) ? raw.habits_not_done.filter((id): id is string => typeof id === "string") : []),
      ...state.checked,
    ]);
    const habits = checkableHabitsOn(this.plugin.settings.habits, date, existingHabitIds);
    if (habits.length > 0) {
      const habitField = body.createEl("fieldset", { cls: "echo-journal__habit-field" });
      habitField.createEl("legend", { text: `${t("editor.habits")} · ${t("editor.habitTapHint")}` });
      const chips = habitField.createDiv({ cls: "echo-journal__editor-habit-chips" });
      const yesterday = addDays(date, -1);
      for (const habit of habits) {
        const missedYesterday = Boolean(
          yesterdayDoneIds
          && habit.status === "active"
          && isLocalDate(habit.trackingOrigin)
          && compareDates(habit.trackingOrigin, yesterday) <= 0
          && !yesterdayDoneIds.has(habit.habitId),
        );
        const chip = chips.createEl("button", {
          cls: "echo-journal__editor-habit-chip",
          attr: { type: "button" },
        });
        const topLine = chip.createSpan({ cls: "echo-journal__editor-habit-chip-main" });
        const subLine = chip.createSpan({ cls: "echo-journal__editor-habit-chip-sub" });

        const syncChip = (): void => {
          const isDone = state.checked.has(habit.habitId);
          const isMini = isDone && state.mini.has(habit.habitId);
          chip.classList.toggle("is-done", isDone && !isMini);
          chip.classList.toggle("is-mini", isMini);
          chip.classList.toggle("is-not-done", !isDone);
          chip.dataset.state = isMini ? "mini" : isDone ? "done" : "not_done";
          chip.setAttribute("aria-pressed", isMini ? "mixed" : String(isDone));
          if (isMini) {
            const suffix = habit.miniGoal ? habit.miniGoal : t("editor.habitMiniSuffix");
            topLine.setText(`◐ ${habit.label} · ${suffix}`);
          } else if (isDone) {
            topLine.setText(`✓ ${habit.label}`);
          } else {
            topLine.setText(`○ ${habit.label}`);
          }
          if (!isDone && missedYesterday) {
            subLine.setText(t("editor.habitYesterdayMissed"));
            subLine.hidden = false;
            subLine.classList.add("is-nudge");
          } else if (habit.anchor) {
            subLine.setText(habit.anchor);
            subLine.hidden = false;
            subLine.classList.remove("is-nudge");
          } else {
            subLine.setText("");
            subLine.hidden = true;
          }
        };
        syncChip();
        chip.addEventListener("click", () => {
          const isDone = state.checked.has(habit.habitId);
          const isMini = isDone && state.mini.has(habit.habitId);
          if (!isDone) {
            state.checked.add(habit.habitId);
            state.mini.delete(habit.habitId);
          } else if (!isMini) {
            state.mini.add(habit.habitId);
          } else {
            state.checked.delete(habit.habitId);
            state.mini.delete(habit.habitId);
          }
          syncChip();
        });
      }
    }

    const actions = panel.createDiv({ cls: "echo-journal__editor-actions" });
    const save = actions.createEl("button", { text: t("editor.save"), cls: "mod-cta", attr: { type: "button" } });

    const setMobileExpanded = (expanded: boolean): void => {
      panel.classList.toggle("is-collapsed", !expanded);
      mobileToggle.setAttribute("aria-expanded", String(expanded));
      if (expanded) mobileToggle.setText(t("editor.collapseMood"));
      else {
        const selected = sortedMoods(this.plugin.settings.moodAppearance).find((mood) => mood.id === state.mood);
        mobileToggle.setText(selected ? t("editor.selectedMood", { mood: selected.label }) : t("editor.chooseMood"));
      }
    };
    mobileToggle.addEventListener("click", () => {
      setMobileExpanded(panel.classList.contains("is-collapsed"));
    });
    save.addEventListener("click", () => void this.save(view, file, date, state, moodField, error, save));
    // Give the Markdown view host a flex-column layout on both desktop and mobile
    // so the controls stay pinned above .markdown-source-view instead of overflowing
    // .view-content and getting scrolled off-screen when Properties collapse or CM focuses.
    view.contentEl.classList.add("echo-journal-editor-view");
    view.contentEl.prepend(panel);
    view.contentEl.scrollTop = 0;
    const lockHostScroll = (): void => {
      if (view.contentEl.scrollTop !== 0) view.contentEl.scrollTop = 0;
    };
    view.contentEl.addEventListener("scroll", lockHostScroll, { passive: true });
    window.requestAnimationFrame(() => {
      if (panel.isConnected) lockHostScroll();
    });
    this.editorViewCleanup = () => {
      view.contentEl.removeEventListener("scroll", lockHostScroll);
      view.contentEl.classList.remove("echo-journal-editor-view");
    };
    if (Platform.isMobile) this.dockInsideMobileEditor(view, panel, setMobileExpanded);
  }

  private dockInsideMobileEditor(
    view: MarkdownView, panel: HTMLElement, setExpanded: (expanded: boolean) => void, attempt = 0,
  ): void {
    const editorRoot = view.contentEl.querySelector<HTMLElement>(".cm-editor");
    if (!editorRoot) {
      if (attempt >= 3) return;
      const retry = window.setTimeout(() => {
        if (panel.isConnected) this.dockInsideMobileEditor(view, panel, setExpanded, attempt + 1);
      }, 50);
      this.mobileDockCleanup = () => window.clearTimeout(retry);
      return;
    }
    // CodeMirror owns the geometry and scroll anchoring inside .cm-sizer.
    // Arbitrary controls inserted there are not part of its document height,
    // so iOS keyboard/caret scrolling can leave them visible but unreachable.
    // Keep the controls as a sibling of the editor and give each surface one
    // clear scrolling responsibility.
    view.contentEl.classList.add("echo-journal-mobile-editor-view");
    panel.classList.add("is-mobile-docked");
    setExpanded(true);
    const containTouchGesture = (event: TouchEvent): void => {
      // Obsidian may interpret a touch that escapes a scroll boundary as a
      // workspace gesture (for example, opening the command palette). Let the
      // panel keep its native scroll default, but do not bubble that gesture
      // into the workspace after controls have handled it.
      event.stopPropagation();
    };
    for (const eventName of ["touchstart", "touchmove", "touchend", "touchcancel"] as const) {
      panel.addEventListener(eventName, containTouchGesture, { passive: true });
    }
    const viewport = window.visualViewport;
    const updateViewport = (): void => {
      const availableHeight = viewport?.height ?? window.innerHeight;
      panel.style.setProperty("--echo-mobile-visual-height", `${Math.max(availableHeight, 1)}px`);
      panel.classList.toggle("is-keyboard-open", availableHeight < window.innerHeight * 0.78 || availableHeight <= 560);
    };
    updateViewport();
    viewport?.addEventListener("resize", updateViewport);
    viewport?.addEventListener("scroll", updateViewport);
    this.mobileDockCleanup = () => {
      viewport?.removeEventListener("resize", updateViewport);
      viewport?.removeEventListener("scroll", updateViewport);
      for (const eventName of ["touchstart", "touchmove", "touchend", "touchcancel"] as const) {
        panel.removeEventListener(eventName, containTouchGesture);
      }
      view.contentEl.classList.remove("echo-journal-mobile-editor-view");
      panel.style.removeProperty("--echo-mobile-visual-height");
    };
  }

  private async save(
    view: MarkdownView, file: TFile, date: LocalDate, state: DraftUiState,
    moodField: HTMLFieldSetElement, error: HTMLDivElement, save: HTMLButtonElement,
  ): Promise<void> {
      const moodOptional = this.plugin.settings.allowSaveWithoutMood === true;
      if (!state.mood && !moodOptional) {
        const panel = moodField.closest<HTMLElement>(".echo-journal-editor-controls");
        panel?.classList.remove("is-collapsed");
        const toggle = panel?.querySelector<HTMLButtonElement>(".echo-journal__editor-mobile-toggle");
        toggle?.setAttribute("aria-expanded", "true");
        toggle?.setText(t("editor.collapseMood"));
        error.setText(t("editor.chooseMoodError"));
        moodField.focus(); moodField.scrollIntoView({ behavior: "smooth", block: "nearest" });
        return;
      }
      save.disabled = true; save.setText(t("editor.saving")); error.setText("");
      try {
        await this.plugin.journals.assertJournalDate(file, date);
        await view.save();
        await this.plugin.journals.assertJournalDate(file, date);
        await this.plugin.journals.finalize(file, date, state.mood, state.checked, new Date(), state.mini);
        this.drafts.delete(file.path);
        save.disabled = false;
        save.setText(t("editor.save"));
        new Notice(t("editor.saved"));
        void this.plugin.aiEchoes.indexDateInBackground(date);
      } catch (caught) {
        if (caught instanceof DuplicateJournalDateError) this.plugin.showDuplicateFiles(caught.files);
        error.setText(t("editor.saveDraftKept", { error: caught instanceof Error ? caught.message : String(caught) }));
        save.disabled = false; save.setText(t("editor.retrySave"));
        return;
      }
      try {
        await this.plugin.openEcho({
          arrival: "post-save",
          mode: date === todayLocal() ? "today" : "past",
          date,
        });
      } catch (caught) {
        console.error("[Echo-Journal] Failed to open echoes after save", caught);
      }
  }
}
