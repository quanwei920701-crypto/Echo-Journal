import { apiVersion, ButtonComponent, Notice, PluginSettingTab, requireApiVersion, setIcon, Setting, TFile, type SettingDefinitionItem, type SettingGroupItem } from "obsidian";
import { archiveHabit, countCurrentlyActive, createHabit, MAX_ACTIVE_HABITS, restoreHabit, validateNewHabitLabel } from "../domain/habits";
import { moodLabelChoices, sortedMoods } from "../domain/moods";
import type { EchoJournalPluginApi } from "../plugin-api";
import { createMoodColorPicker, createMoodIconPicker } from "../views/mood-pickers";
import { VaultFolderPickerModal } from "../views/folder-picker";
import { t, tn } from "../i18n";
import type { TranslationKey } from "../i18n";
import type { HealthIssue, HealthIssueCode, HealthScanResult, HealthSeverity } from "../domain/health";
import { type HealthScanController, type HealthScanProgress } from "../services/health-check-service";
import { ConfirmActionModal, DiagnosticExportConfirmModal, ImportHistoricalModal } from "../views/modals";
import { DEFAULT_REPORT_MOOD_COLORS, defaultHabitReportColor, habitReportColor } from "../domain/report-colors";
import { validateExternalDailyNotesFolder } from "../domain/external-daily-notes";
import { AI_PROVIDER_PRESETS, defaultAiEchoSettings, getAiProviderPreset } from "../domain/ai-providers";
import { isReasoningModelName, type AiIndexCustomRange, type AiIndexScope } from "../domain/ai-memory";
import { todayLocal } from "../domain/date";
import type { AiProviderId, HabitDefinition, LocalDate } from "../domain/models";
import type { AiIndexProgress, AiIndexStats } from "../services/ai-echo-service";

const HEALTH_TITLE_KEYS: Record<HealthIssueCode, TranslationKey> = {
  DUPLICATE_JOURNAL_DATE: "health.issue.DUPLICATE_JOURNAL_DATE",
  MISSING_ENTRY_SCHEMA: "health.issue.MISSING_ENTRY_SCHEMA",
  UNSUPPORTED_ENTRY_SCHEMA: "health.issue.UNSUPPORTED_ENTRY_SCHEMA",
  MISSING_JOURNAL_MARKER: "health.issue.MISSING_JOURNAL_MARKER",
  INVALID_JOURNAL_DATE: "health.issue.INVALID_JOURNAL_DATE",
  JOURNAL_DATE_PATH_MISMATCH: "health.issue.JOURNAL_DATE_PATH_MISMATCH",
  INVALID_ENTRY_TYPE: "health.issue.INVALID_ENTRY_TYPE",
  INVALID_FIELD_TYPE: "health.issue.INVALID_FIELD_TYPE",
  HABIT_ID_IN_BOTH_STATES: "health.issue.HABIT_ID_IN_BOTH_STATES",
  RECORD_ONLY_HAS_JOURNAL_STATE: "health.issue.RECORD_ONLY_HAS_JOURNAL_STATE",
  UNKNOWN_HABIT_ID: "health.issue.UNKNOWN_HABIT_ID",
  EMPTY_HABIT_ID: "health.issue.EMPTY_HABIT_ID",
  DUPLICATE_HABIT_ID: "health.issue.DUPLICATE_HABIT_ID",
  DUPLICATE_CHECKIN_ID: "health.issue.DUPLICATE_CHECKIN_ID",
  CHECKIN_AFTER_ARCHIVE: "health.issue.CHECKIN_AFTER_ARCHIVE",
  TRACKING_ORIGIN_AFTER_CHECKIN: "health.issue.TRACKING_ORIGIN_AFTER_CHECKIN",
  UNMATCHED_HABIT_SNAPSHOT: "health.issue.UNMATCHED_HABIT_SNAPSHOT",
  BROKEN_JOURNAL_LINK: "health.issue.BROKEN_JOURNAL_LINK",
  AMBIGUOUS_JOURNAL_LINK: "health.issue.AMBIGUOUS_JOURNAL_LINK",
  METADATA_NOT_READY: "health.issue.METADATA_NOT_READY",
  RECOVERY_CHECKSUM_FAILED: "health.issue.RECOVERY_CHECKSUM_FAILED",
  SETTINGS_UNRECOVERABLE: "health.issue.SETTINGS_UNRECOVERABLE",
  SETTINGS_RECOVERY_MISMATCH: "health.issue.SETTINGS_RECOVERY_MISMATCH",
  SETTINGS_MISSING_RECOVERY_AVAILABLE: "health.issue.SETTINGS_MISSING_RECOVERY_AVAILABLE",
  RECOVERY_PRIMARY_FAILED_BACKUP_VALID: "health.issue.RECOVERY_PRIMARY_FAILED_BACKUP_VALID",
  ONBOARDING_STATE_MISMATCH: "health.issue.ONBOARDING_STATE_MISMATCH",
  RECOVERY_STALE: "health.issue.RECOVERY_STALE",
  FILE_READ_FAILED: "health.issue.FILE_READ_FAILED",
  SCAN_FAILED: "health.issue.SCAN_FAILED",
};

const HEALTH_IMPACT_KEYS: Record<HealthSeverity, TranslationKey> = {
  info: "health.impact.info", warning: "health.impact.warning", error: "health.impact.error",
  blocked: "health.impact.blocked", scan_failed: "health.impact.scanFailed",
};

export class EchoJournalSettingTab extends PluginSettingTab {
  private addingHabit = false;
  private newHabitDraft = "";
  private statusMessage = "";
  private statusEl?: HTMLElement;
  private readonly inlineStatus = new Map<string, { message: string; error: boolean }>();
  private readonly openGroups = new Set<string>();
  private healthState: "idle" | "scanning" | "completed" | "canceled" | "failed" | "exporting" | "exported" | "export_failed" = "idle";
  private healthResult?: HealthScanResult;
  private healthController?: HealthScanController;
  private healthProgress?: HealthScanProgress;
  private healthProgressEl?: HTMLElement;
  private healthSeverityFilter: "all" | "error" | "warning" = "all";
  private healthTypeFilter: "all" | HealthIssueCode = "all";
  private healthExportPath = "";
  private healthExportError = "";
  private aiProgressUnsubscribe?: () => void;
  private tipDismissCleanup?: () => void;
  private habitCountSequence = 0;
  private habitCheckCounts = new Map<string, number>();
  private pendingHabitHolders: Array<{ habit: HabitDefinition; actionsEl: HTMLElement; statusKey: string }> = [];
  private habitRefreshScheduled = false;
  private readonly deletingHabitIds = new Set<string>();

  constructor(private readonly plugin: EchoJournalPluginApi) { super(plugin.app, plugin); }

  hide(): void {
    this.aiProgressUnsubscribe?.();
    this.aiProgressUnsubscribe = undefined;
    this.tipDismissCleanup?.();
    this.tipDismissCleanup = undefined;
    this.pendingHabitHolders = [];
    this.habitRefreshScheduled = false;
    super.hide();
  }

  private createSettingsGroup(parent: HTMLElement, key: string, summaryText: string): HTMLElement {
    const details = parent.createEl("details", { cls: "echo-journal__settings-group" });
    details.open = this.openGroups.has(key);
    details.createEl("summary", { text: summaryText, cls: "echo-journal__settings-group-summary" });
    details.addEventListener("toggle", () => {
      if (details.open) this.openGroups.add(key);
      else this.openGroups.delete(key);
    });
    return details.createDiv({ cls: "echo-journal__settings-group-body" });
  }

  private refreshPreserving(focusKey: string, fallbackKey = "new-habit"): void {
    const host = this.containerEl.closest<HTMLElement>(".vertical-tab-content-container") ?? this.containerEl;
    const scrollTop = host.scrollTop;
    if (requireApiVersion("1.13.0")) {
      this.update();
    } else {
      this.renderTab();
    }
    const view = this.containerEl.ownerDocument.defaultView ?? window;
    view.requestAnimationFrame(() => {
      host.scrollTop = scrollTop;
      (this.containerEl.querySelector<HTMLElement>(`[data-echo-focus-key="${focusKey}"]`)
        ?? this.containerEl.querySelector<HTMLElement>(`[data-echo-focus-key="${fallbackKey}"]`))?.focus();
    });
  }

  private announce(message: string): void {
    this.statusMessage = message;
    this.statusEl?.setText(message);
  }

  private attachInlineStatus(setting: Setting, key: string): void {
    const saved = this.inlineStatus.get(key);
    const status = setting.descEl.createDiv({
      text: saved?.message ?? "",
      cls: `echo-journal__setting-inline-status${saved?.error ? " is-error" : ""}`,
      attr: { "aria-live": "polite" },
    });
    status.dataset.echoStatusKey = key;
  }

  private reportStatus(key: string, message: string, error = false): void {
    this.inlineStatus.set(key, { message, error });
    this.announce(message);
    const status = Array.from(this.containerEl.querySelectorAll<HTMLElement>("[data-echo-status-key]"))
      .find((candidate) => candidate.dataset.echoStatusKey === key);
    status?.setText(message);
    status?.toggleClass("is-error", error);
  }

  private closeAllTips(exceptField?: HTMLElement): void {
    for (const openField of Array.from(this.containerEl.querySelectorAll<HTMLElement>(".echo-journal__habit-micro-field.is-tip-open"))) {
      if (openField === exceptField) continue;
      openField.classList.remove("is-tip-open");
      openField.querySelector<HTMLButtonElement>(".echo-journal__info-tip-btn")?.setAttribute("aria-expanded", "false");
    }
  }

  private prepareContainerHost(): void {
    this.containerEl.addClass("echo-journal", "echo-journal__settings");
    if (this.tipDismissCleanup) return;
    const doc = this.containerEl.ownerDocument;
    const onDocClick = (event: MouseEvent): void => {
      const target = event.target instanceof HTMLElement ? event.target : null;
      const field = target?.closest<HTMLElement>(".echo-journal__habit-micro-field") ?? undefined;
      this.closeAllTips(field);
    };
    const onDocKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") this.closeAllTips();
    };
    doc.addEventListener("click", onDocClick);
    doc.addEventListener("keydown", onDocKeyDown);
    this.tipDismissCleanup = () => {
      doc.removeEventListener("click", onDocClick);
      doc.removeEventListener("keydown", onDocKeyDown);
    };
  }

  private scheduleHabitCountRefresh(habit: HabitDefinition, actionsEl: HTMLElement, statusKey: string): void {
    this.pendingHabitHolders.push({ habit, actionsEl, statusKey });
    if (this.habitRefreshScheduled) return;
    this.habitRefreshScheduled = true;
    queueMicrotask(() => {
      this.habitRefreshScheduled = false;
      const holders = this.pendingHabitHolders;
      this.pendingHabitHolders = [];
      if (holders.length === 0) return;
      const countSeq = ++this.habitCountSequence;
      void this.plugin.journals.countHabitCheckIns().then((counts) => {
        if (countSeq !== this.habitCountSequence || !this.containerEl.isConnected) return;
        this.habitCheckCounts = counts;
        for (const holder of holders) {
          if (!holder.actionsEl.isConnected) continue;
          this.renderHabitActions(holder.actionsEl, holder.habit, counts.get(holder.habit.habitId) ?? 0, holder.statusKey);
        }
      }).catch(() => undefined);
    });
  }

  private mountDeclarativeBlock(setting: Setting, renderContent: (host: HTMLElement) => void): void {
    this.prepareContainerHost();
    setting.settingEl.addClass("echo-journal__declarative-block");
    setting.infoEl.remove();
    renderContent(setting.controlEl);
    this.syncSettingLayoutClasses(setting.controlEl);
  }

  getControlValue(key: string): unknown {
    switch (key) {
      case "useYearFolders": return this.plugin.settings.useYearFolders;
      case "calendarMoodDisplay": return this.plugin.settings.calendarMoodDisplay;
      case "allowSaveWithoutMood": return this.plugin.settings.allowSaveWithoutMood === true;
      case "dailyPromptEnabled": return this.plugin.settings.dailyPromptEnabled !== false;
      case "anniversaryEchoEnabled": return this.plugin.settings.anniversaryEchoEnabled;
      case "superEchoEnabled": return this.plugin.settings.superEchoEnabled;
      case "summaryLength": return this.plugin.settings.summaryLength;
      default: return undefined;
    }
  }

  async setControlValue(key: string, value: unknown): Promise<void> {
    switch (key) {
      case "useYearFolders":
        this.plugin.settings.useYearFolders = Boolean(value);
        await this.plugin.saveSettings();
        return;
      case "calendarMoodDisplay":
        if (value === "none" || value === "color" || value === "icon") {
          this.plugin.settings.calendarMoodDisplay = value;
          await this.plugin.saveSettings();
        }
        return;
      case "allowSaveWithoutMood":
        this.plugin.settings.allowSaveWithoutMood = Boolean(value);
        await this.plugin.saveSettings();
        return;
      case "dailyPromptEnabled":
        this.plugin.settings.dailyPromptEnabled = Boolean(value);
        await this.plugin.saveSettings();
        return;
      case "anniversaryEchoEnabled":
        this.plugin.settings.anniversaryEchoEnabled = Boolean(value);
        await this.plugin.saveSettings();
        return;
      case "superEchoEnabled":
        this.plugin.settings.superEchoEnabled = Boolean(value);
        await this.plugin.saveSettings();
        return;
      case "summaryLength": {
        const parsed = typeof value === "number" ? value : Number(value);
        if (!Number.isInteger(parsed) || parsed < 40 || parsed > 300) return;
        this.plugin.settings.summaryLength = parsed;
        await this.plugin.saveSettings();
        return;
      }
      default:
        return;
    }
  }

  getSettingDefinitions(): SettingDefinitionItem[] {
    const activeCount = countCurrentlyActive(this.plugin.settings.habits);
    const sortedHabits = [...this.plugin.settings.habits].sort((a, b) => a.order - b.order);

    const habitItems: SettingGroupItem[] = [
      {
        name: t("settings.newHabit"),
        desc: `${t("settings.activeHabitCount", { count: activeCount })} · ${this.addingHabit ? t("settings.newHabitEditDesc") : t("settings.newHabitOpenDesc")}`,
        aliases: ["habit", "micro-habit", "add habit", "new habit"],
        render: (setting) => {
          this.prepareContainerHost();
          this.populateCreateHabitSetting(setting, activeCount);
          this.syncSettingLayoutClasses(setting.settingEl);
        },
      },
    ];

    for (const habit of sortedHabits) {
      const habitStatusKey = `habit-${habit.habitId}`;
      habitItems.push({
        name: habit.label,
        desc: habit.status === "active" ? t("settings.using") : t("common.archived"),
        aliases: ["habit", "archive", "restore", "delete"],
        render: (setting) => {
          this.prepareContainerHost();
          this.populateHabitRowSetting(setting, habit, habitStatusKey, (holder) => {
            this.scheduleHabitCountRefresh(holder.habit, holder.actionsEl, holder.statusKey);
          });
          this.syncSettingLayoutClasses(setting.settingEl);
        },
      });
      if (habit.status !== "archived") {
        habitItems.push({
          name: `${habit.label} — ${t("settings.habitMiniLabel")} / ${t("settings.habitAnchorLabel")}`,
          desc: t("settings.habitMiniTipTitle"),
          aliases: ["minimal step", "micro-habit", "daily trigger", "anchor"],
          render: (setting) => {
            this.prepareContainerHost();
            setting.settingEl.addClass("echo-journal__habit-micro-setting");
            setting.infoEl.remove();
            this.renderHabitMicroControls(setting.controlEl, habit, habitStatusKey);
          },
        });
      }
    }

    return [
      {
        type: "group",
        heading: t("settings.languageHeading"),
        items: [
          {
            name: t("settings.languageName"),
            desc: t("settings.languageDesc"),
            aliases: ["language", "locale", "English", "Chinese"],
            render: (setting) => {
              this.prepareContainerHost();
              this.populateLanguageSetting(setting);
              this.syncSettingLayoutClasses(setting.settingEl);
            },
          },
        ],
      },
      {
        type: "group",
        heading: t("settings.storageHeading"),
        items: [
          {
            name: t("settings.folderName"),
            desc: t("settings.folderDesc"),
            aliases: ["journal folder", "storage", "directory", "path"],
            render: (setting) => {
              this.prepareContainerHost();
              this.populateJournalFolderSetting(setting);
              this.syncSettingLayoutClasses(setting.settingEl);
            },
          },
          {
            name: t("settings.yearFolders"),
            desc: t("settings.yearFoldersDesc"),
            aliases: ["year folders", "subfolders", "archive by year"],
            control: {
              type: "toggle",
              key: "useYearFolders",
              defaultValue: false,
            },
          },
          {
            name: t("settings.importName"),
            desc: t("settings.importDesc"),
            aliases: ["import", "migrate", "historical diaries", "daily notes"],
            render: (setting) => {
              this.prepareContainerHost();
              this.populateImportSetting(setting);
              this.syncSettingLayoutClasses(setting.settingEl);
            },
          },
          {
            name: t("settings.externalDailyNotesName"),
            desc: t("settings.externalDailyNotesDesc"),
            aliases: ["external daily notes", "read-only", "link folder", "echoes"],
            render: (setting) => {
              this.prepareContainerHost();
              this.populateExternalFolderSetting(setting);
              this.syncSettingLayoutClasses(setting.settingEl);
            },
          },
        ],
      },
      {
        type: "group",
        heading: t("settings.calendarHeading"),
        items: [
          {
            name: t("calendar.displayStyle"),
            desc: t("settings.displayStyleDesc"),
            aliases: ["calendar", "mood color", "mood icon", "display style"],
            control: {
              type: "dropdown",
              key: "calendarMoodDisplay",
              defaultValue: "color",
              options: {
                none: t("calendar.none"),
                color: t("calendar.color"),
                icon: t("calendar.icon"),
              },
            },
          },
        ],
      },
      {
        type: "group",
        heading: t("settings.writingHeading"),
        items: [
          {
            name: t("settings.allowSaveWithoutMood"),
            desc: t("settings.allowSaveWithoutMoodDesc"),
            aliases: ["mood optional", "save without mood"],
            control: {
              type: "toggle",
              key: "allowSaveWithoutMood",
              defaultValue: false,
            },
          },
          {
            name: t("settings.dailyPromptEnabled"),
            desc: t("settings.dailyPromptEnabledDesc"),
            aliases: ["daily prompt", "reflection prompt", "writing prompt"],
            control: {
              type: "toggle",
              key: "dailyPromptEnabled",
              defaultValue: true,
            },
          },
        ],
      },
      {
        type: "group",
        heading: t("settings.groupMoodSummary"),
        items: [
          {
            name: t("settings.groupMoodSummary"),
            desc: t("settings.moodDesc"),
            aliases: ["mood", "emoji", "color", "icon", "appearance"],
            render: (setting) => {
              this.mountDeclarativeBlock(setting, (host) => {
                this.renderMoodAppearanceSection(host);
              });
            },
          },
          {
            name: t("settings.groupReportSummary"),
            desc: t("settings.reportHeading"),
            aliases: ["report", "mood spectrum", "palette", "heatmap color"],
            render: (setting) => {
              this.mountDeclarativeBlock(setting, (host) => {
                const reportBody = this.createSettingsGroup(host, "report", t("settings.groupReportSummary"));
                this.renderReportSettings(reportBody);
              });
            },
          },
        ],
      },
      {
        type: "group",
        heading: t("settings.habitHeading"),
        items: habitItems,
      },
      {
        type: "group",
        heading: t("settings.echoHeading"),
        items: [
          {
            name: t("settings.anniversary"),
            aliases: ["on this day", "anniversary echo"],
            control: {
              type: "toggle",
              key: "anniversaryEchoEnabled",
              defaultValue: true,
            },
          },
          {
            name: t("settings.connected"),
            aliases: ["connected echoes", "super echo", "related days"],
            control: {
              type: "toggle",
              key: "superEchoEnabled",
              defaultValue: true,
            },
          },
          {
            name: t("settings.summaryLength"),
            desc: t("settings.summaryLengthDesc"),
            aliases: ["summary", "snippet length", "echo excerpt"],
            control: {
              type: "number",
              key: "summaryLength",
              defaultValue: 120,
              min: 40,
              max: 300,
              step: 1,
            },
          },
        ],
      },
      {
        type: "group",
        heading: t("settings.aiHeading"),
        items: [
          {
            name: t("settings.aiEnabled"),
            desc: t("settings.aiEnabledDesc"),
            aliases: ["AI", "Ollama", "DeepSeek", "OpenAI", "Claude", "Gemini", "Kimi", "Qwen", "API key", "semantic echoes", "reflection"],
            render: (setting) => {
              this.aiProgressUnsubscribe?.();
              this.aiProgressUnsubscribe = undefined;
              this.mountDeclarativeBlock(setting, (host) => {
                this.renderAiEchoSettings(host, false);
              });
              return () => {
                this.aiProgressUnsubscribe?.();
                this.aiProgressUnsubscribe = undefined;
              };
            },
          },
        ],
      },
      {
        type: "group",
        heading: t("settings.exportHeading"),
        items: [
          {
            name: t("settings.exportHeading"),
            desc: t("settings.exportDesc"),
            aliases: ["export", "CSV", "JSON", "backup"],
            render: (setting) => {
              this.prepareContainerHost();
              this.populateExportSetting(setting);
              this.syncSettingLayoutClasses(setting.settingEl);
            },
          },
          {
            name: t("health.heading"),
            desc: t("settings.groupHealthSummary"),
            aliases: ["health", "diagnostics", "repair", "duplicate"],
            render: (setting) => {
              this.mountDeclarativeBlock(setting, (host) => {
                if (this.healthState !== "idle") this.openGroups.add("health");
                const healthBody = this.createSettingsGroup(host, "health", t("settings.groupHealthSummary"));
                this.renderHealthSection(healthBody);
              });
            },
          },
        ],
      },
    ];
  }

  display(): void {
    this.renderTab();
  }

  private renderTab(): void {
    this.aiProgressUnsubscribe?.();
    this.aiProgressUnsubscribe = undefined;
    this.tipDismissCleanup?.();
    this.tipDismissCleanup = undefined;

    const { containerEl } = this;
    containerEl.empty();
    this.prepareContainerHost();

    this.statusEl = containerEl.createDiv({ text: this.statusMessage, cls: "echo-journal__settings-status", attr: { "aria-live": "polite" } });
    new Setting(containerEl).setName(t("settings.languageHeading")).setHeading();
    const languageRow = new Setting(containerEl).setName(t("settings.languageName")).setDesc(t("settings.languageDesc"));
    this.populateLanguageSetting(languageRow);

    new Setting(containerEl).setName(t("settings.storageHeading")).setHeading();
    const folderRow = new Setting(containerEl).setName(t("settings.folderName")).setDesc(t("settings.folderDesc"));
    this.populateJournalFolderSetting(folderRow);
    new Setting(containerEl).setName(t("settings.yearFolders")).setDesc(t("settings.yearFoldersDesc"))
      .addToggle((toggle) => toggle.setValue(this.plugin.settings.useYearFolders).onChange(async (value) => {
        this.plugin.settings.useYearFolders = value; await this.plugin.saveSettings();
      }));
    const importRow = new Setting(containerEl).setName(t("settings.importName")).setDesc(t("settings.importDesc"));
    this.populateImportSetting(importRow);
    const externalRow = new Setting(containerEl)
      .setName(t("settings.externalDailyNotesName"))
      .setDesc(t("settings.externalDailyNotesDesc"));
    this.populateExternalFolderSetting(externalRow);

    new Setting(containerEl).setName(t("settings.calendarHeading")).setHeading();
    new Setting(containerEl).setName(t("calendar.displayStyle")).setDesc(t("settings.displayStyleDesc"))
      .addDropdown((dropdown) => dropdown.addOptions({ none: t("calendar.none"), color: t("calendar.color"), icon: t("calendar.icon") })
        .setValue(this.plugin.settings.calendarMoodDisplay).onChange(async (value) => {
          this.plugin.settings.calendarMoodDisplay = value as "none" | "color" | "icon"; await this.plugin.saveSettings();
        }));

    new Setting(containerEl).setName(t("settings.writingHeading")).setHeading();
    new Setting(containerEl).setName(t("settings.allowSaveWithoutMood")).setDesc(t("settings.allowSaveWithoutMoodDesc"))
      .addToggle((toggle) => toggle.setValue(this.plugin.settings.allowSaveWithoutMood === true).onChange(async (value) => {
        this.plugin.settings.allowSaveWithoutMood = value; await this.plugin.saveSettings();
      }));
    new Setting(containerEl).setName(t("settings.dailyPromptEnabled")).setDesc(t("settings.dailyPromptEnabledDesc"))
      .addToggle((toggle) => toggle.setValue(this.plugin.settings.dailyPromptEnabled !== false).onChange(async (value) => {
        this.plugin.settings.dailyPromptEnabled = value; await this.plugin.saveSettings();
      }));

    this.renderMoodAppearanceSection(containerEl);

    const reportBody = this.createSettingsGroup(containerEl, "report", t("settings.groupReportSummary"));
    this.renderReportSettings(reportBody);

    new Setting(containerEl).setName(t("settings.habitHeading")).setHeading();
    const activeCount = countCurrentlyActive(this.plugin.settings.habits);
    containerEl.createEl("p", {
      text: t("settings.activeHabitCount", { count: activeCount }),
      cls: "echo-journal__muted echo-journal__habit-limit",
    });
    const createRow = new Setting(containerEl).setName(t("settings.newHabit"))
      .setDesc(this.addingHabit ? t("settings.newHabitEditDesc") : t("settings.newHabitOpenDesc"));
    this.populateCreateHabitSetting(createRow, activeCount);

    const habitActionHolders: Array<{ habit: HabitDefinition; actionsEl: HTMLElement; statusKey: string }> = [];
    for (const habit of [...this.plugin.settings.habits].sort((a, b) => a.order - b.order)) {
      const habitStatusKey = `habit-${habit.habitId}`;
      const row = new Setting(containerEl).setName(habit.label).setDesc(habit.status === "active" ? t("settings.using") : t("common.archived"));
      this.populateHabitRowSetting(row, habit, habitStatusKey, (holder) => {
        habitActionHolders.push(holder);
      });

      if (habit.status !== "archived") {
        const microRow = new Setting(containerEl).setClass("echo-journal__habit-micro-setting");
        microRow.infoEl.remove();
        this.renderHabitMicroControls(microRow.controlEl, habit, habitStatusKey);
      }
    }

    if (habitActionHolders.length > 0) {
      const countSeq = ++this.habitCountSequence;
      void this.plugin.journals.countHabitCheckIns().then((counts) => {
        if (countSeq !== this.habitCountSequence || !containerEl.isConnected) return;
        this.habitCheckCounts = counts;
        for (const holder of habitActionHolders) {
          this.renderHabitActions(holder.actionsEl, holder.habit, counts.get(holder.habit.habitId) ?? 0, holder.statusKey);
        }
      }).catch(() => undefined);
    }

    new Setting(containerEl).setName(t("settings.echoHeading")).setHeading();
    new Setting(containerEl).setName(t("settings.anniversary")).addToggle((toggle) => toggle
      .setValue(this.plugin.settings.anniversaryEchoEnabled).onChange(async (value) => {
        this.plugin.settings.anniversaryEchoEnabled = value; await this.plugin.saveSettings();
      }));
    new Setting(containerEl).setName(t("settings.connected")).addToggle((toggle) => toggle
      .setValue(this.plugin.settings.superEchoEnabled).onChange(async (value) => {
        this.plugin.settings.superEchoEnabled = value; await this.plugin.saveSettings();
      }));
    new Setting(containerEl).setName(t("settings.summaryLength")).setDesc(t("settings.summaryLengthDesc"))
      .addText((text) => {
        text.inputEl.type = "number"; text.inputEl.min = "40"; text.inputEl.max = "300";
        text.setValue(String(this.plugin.settings.summaryLength)).onChange(async (value) => {
          const parsed = Number(value);
          if (!Number.isInteger(parsed) || parsed < 40 || parsed > 300) return;
          this.plugin.settings.summaryLength = parsed; await this.plugin.saveSettings();
        });
      });

    this.renderAiEchoSettings(containerEl, true);

    new Setting(containerEl).setName(t("settings.exportHeading")).setHeading();
    containerEl.createEl("p", { text: t("settings.exportDesc"), cls: "echo-journal__muted" });
    const exportSetting = new Setting(containerEl);
    this.populateExportSetting(exportSetting);
    if (this.healthState !== "idle") this.openGroups.add("health");
    const healthBody = this.createSettingsGroup(containerEl, "health", t("settings.groupHealthSummary"));
    this.renderHealthSection(healthBody);
    this.syncSettingLayoutClasses(containerEl);
  }

  private populateLanguageSetting(languageRow: Setting): void {
    languageRow.addDropdown((dropdown) => {
      dropdown.selectEl.dataset.echoFocusKey = "language";
      dropdown.addOptions({
        system: t("settings.languageSystem"),
        en: t("settings.languageEnglish"),
        "zh-CN": t("settings.languageChinese"),
      }).setValue(this.plugin.settings.language).onChange(async (value) => {
        const previous = this.plugin.settings.language;
        this.plugin.settings.language = value as typeof previous;
        try {
          this.plugin.applyLanguagePreference();
          await this.plugin.saveSettings();
          this.inlineStatus.clear();
          this.statusMessage = t("settings.languageSaved");
          this.refreshPreserving("language");
        } catch (error) {
          this.plugin.settings.language = previous;
          this.plugin.applyLanguagePreference();
          this.reportStatus("language", t("common.saveFailed", { error: error instanceof Error ? error.message : String(error) }), true);
          dropdown.setValue(previous);
        }
      });
    });
    this.attachInlineStatus(languageRow, "language");
  }

  private populateJournalFolderSetting(folderRow: Setting): void {
    folderRow
      .addText((text) => {
        let lastSaved = this.plugin.settings.journalFolder;
        text.inputEl.setAttribute("data-echo-focus-key", "journal-folder");
        text.inputEl.autocomplete = "off";
        text.inputEl.spellcheck = false;
        text.setValue(lastSaved).onChange(async (value) => {
          const clean = value.trim();
          if (!clean || clean.includes("..") || clean.startsWith("/")) {
            new Notice(t("settings.safeFolder"));
            text.setValue(lastSaved);
            return;
          }
          try {
            this.plugin.journals.validateFolderTarget(clean);
            this.plugin.settings.journalFolder = clean;
            await this.plugin.saveSettings();
            lastSaved = clean;
          } catch (error) {
            text.setValue(lastSaved);
            new Notice(t("settings.folderNotSaved", { error: error instanceof Error ? error.message : String(error) }), 8000);
          }
        });
      })
      .addButton((button) => button
        .setButtonText(t("settings.chooseFolder"))
        .setTooltip(t("settings.browseFolder"))
        .onClick(() => new VaultFolderPickerModal(this.plugin.app, (folder) => {
          const previous = this.plugin.settings.journalFolder;
          try {
            this.plugin.journals.validateFolderTarget(folder.path);
            this.plugin.settings.journalFolder = folder.path;
            void this.plugin.saveSettings().then(() => {
              this.reportStatus("journal-folder", t("settings.folderSaved"));
              this.refreshPreserving("journal-folder");
            }).catch((error: unknown) => {
              this.plugin.settings.journalFolder = previous;
              this.reportStatus("journal-folder", t("settings.folderNotSaved", { error: error instanceof Error ? error.message : String(error) }), true);
            });
          } catch (error) {
            this.plugin.settings.journalFolder = previous;
            this.reportStatus("journal-folder", t("settings.folderNotSaved", { error: error instanceof Error ? error.message : String(error) }), true);
          }
        }).open()));
    folderRow.settingEl.addClass("echo-journal__folder-setting");
    this.attachInlineStatus(folderRow, "journal-folder");
  }

  private populateImportSetting(importRow: Setting): void {
    importRow.addButton((button) => {
      button.buttonEl.dataset.echoFocusKey = "import-historical";
      button.setButtonText(t("settings.importAction"))
        .setCta()
        .onClick(() => new ImportHistoricalModal(
          this.plugin,
          () => this.refreshPreserving("import-historical"),
          this.plugin.settings.externalDailyNotesFolder ?? "",
        ).open());
    });
  }

  private populateExternalFolderSetting(externalRow: Setting): void {
    let externalTextInput: HTMLInputElement | undefined;
    const applyExternalFolder = async (rawValue: string, refresh = false): Promise<boolean> => {
      const check = validateExternalDailyNotesFolder(rawValue, this.plugin.settings.journalFolder);
      if (!check.ok) {
        const message = check.reason === "overlap" ? t("settings.externalDailyNotesOverlap") : t("settings.safeFolder");
        this.reportStatus("external-daily-notes", message, true);
        new Notice(message, 6000);
        return false;
      }
      const previous = this.plugin.settings.externalDailyNotesFolder ?? "";
      this.plugin.settings.externalDailyNotesFolder = check.normalized;
      try {
        await this.plugin.saveSettings();
        let statusText: string;
        if (!check.normalized) {
          statusText = t("settings.externalDailyNotesCleared");
        } else {
          const stats = this.plugin.journals.externalDailyNotesStats();
          statusText = stats.duplicateSkipped > 0 || stats.unrecognized > 0
            ? t("settings.externalDailyNotesSaved", {
              count: stats.indexed,
              duplicates: stats.duplicateSkipped,
              unrecognized: stats.unrecognized,
            })
            : tn("settings.externalDailyNotesSavedSimpleOne", "settings.externalDailyNotesSavedSimple", stats.indexed);
        }
        this.reportStatus("external-daily-notes", statusText);
        if (refresh) this.refreshPreserving("external-daily-notes");
        return true;
      } catch (error) {
        this.plugin.settings.externalDailyNotesFolder = previous;
        this.reportStatus("external-daily-notes", t("common.saveFailed", { error: error instanceof Error ? error.message : String(error) }), true);
        return false;
      }
    };
    externalRow
      .addText((text) => {
        externalTextInput = text.inputEl;
        text.inputEl.setAttribute("data-echo-focus-key", "external-daily-notes");
        text.inputEl.autocomplete = "off";
        text.inputEl.spellcheck = false;
        text.setPlaceholder(t("settings.externalDailyNotesPlaceholder"))
          .setValue(this.plugin.settings.externalDailyNotesFolder ?? "");
        text.inputEl.addEventListener("change", () => void (async () => {
          const ok = await applyExternalFolder(text.getValue(), true);
          if (!ok) text.setValue(this.plugin.settings.externalDailyNotesFolder ?? "");
        })());
      })
      .addButton((button) => button
        .setButtonText(t("settings.chooseFolder"))
        .setTooltip(t("settings.browseFolder"))
        .onClick(() => new VaultFolderPickerModal(this.plugin.app, (folder) => {
          void applyExternalFolder(folder.path, true).then((ok) => {
            if (!ok && externalTextInput) externalTextInput.value = this.plugin.settings.externalDailyNotesFolder ?? "";
          });
        }).open()));
    if (this.plugin.settings.externalDailyNotesFolder) {
      externalRow.addButton((button) => button
        .setButtonText(t("settings.externalDailyNotesClear"))
        .onClick(() => void applyExternalFolder("", true)));
    }
    externalRow.settingEl.addClass("echo-journal__folder-setting");
    this.attachInlineStatus(externalRow, "external-daily-notes");
  }

  private renderMoodAppearanceSection(parent: HTMLElement): void {
    const moodBody = this.createSettingsGroup(parent, "mood", t("settings.groupMoodSummary"));
    moodBody.createEl("p", { text: t("settings.moodDesc"), cls: "echo-journal__muted" });
    for (const [index, mood] of sortedMoods(this.plugin.settings.moodAppearance).entries()) {
      const target = this.plugin.settings.moodAppearance.find((item) => item.id === mood.id);
      if (!target) continue;
      const statusKey = `mood-${mood.id}`;
      const row = new Setting(moodBody).setName(t("settings.moodNumber", { index: index + 1 })).setDesc(t("settings.moodStableDesc"))
        .addDropdown((dropdown) => {
          const choices = [...moodLabelChoices()[mood.id]];
          if (!choices.includes(mood.label)) choices.unshift(mood.label);
          for (const label of choices) dropdown.addOption(label, label);
          dropdown.setValue(mood.label).onChange(async (value) => {
            const previous = target.label;
            target.label = value;
            try {
              await this.plugin.saveSettings();
              this.reportStatus(statusKey, t("settings.moodSaved"));
            } catch (error) {
              target.label = previous;
              dropdown.setValue(previous);
              this.reportStatus(statusKey, t("common.saveFailed", { error: error instanceof Error ? error.message : String(error) }), true);
            }
          });
          dropdown.selectEl.setAttribute("aria-label", t("settings.moodLabelAria", { index: index + 1 }));
        });
      row.settingEl.addClass("echo-journal__mood-setting-item");
      const iconFocusKey = `${statusKey}-icon`;
      const colorFocusKey = `${statusKey}-color`;
      const iconPicker = createMoodIconPicker(row.controlEl, mood.icon, async (value) => {
        const previous = target.icon;
        target.icon = value;
        try {
          await this.plugin.saveSettings();
          this.reportStatus(statusKey, t("settings.iconSaved"));
        } catch (error) {
          target.icon = previous;
          this.reportStatus(statusKey, t("common.saveFailed", { error: error instanceof Error ? error.message : String(error) }), true);
          this.refreshPreserving(iconFocusKey);
        }
      });
      iconPicker.querySelector<HTMLElement>("summary")?.setAttribute("data-echo-focus-key", iconFocusKey);
      const colorPicker = createMoodColorPicker(row.controlEl, mood.color, async (value) => {
        const previous = target.color;
        target.color = value;
        try {
          await this.plugin.saveSettings();
          this.reportStatus(statusKey, t("settings.colorSaved"));
        } catch (error) {
          target.color = previous;
          this.reportStatus(statusKey, t("common.saveFailed", { error: error instanceof Error ? error.message : String(error) }), true);
          this.refreshPreserving(colorFocusKey);
        }
      });
      colorPicker.querySelector<HTMLElement>("summary")?.setAttribute("data-echo-focus-key", colorFocusKey);
      this.attachInlineStatus(row, statusKey);
    }
  }

  private populateCreateHabitSetting(createRow: Setting, activeCount: number): void {
    this.attachInlineStatus(createRow, "habit-create");
    if (!this.addingHabit) {
      createRow.addButton((button) => {
        button.buttonEl.dataset.echoFocusKey = "new-habit";
        button.setButtonText(t("settings.newHabit"))
          .setDisabled(activeCount >= MAX_ACTIVE_HABITS)
          .onClick(() => { this.addingHabit = true; this.refreshPreserving("new-habit-input"); });
      });
      return;
    }
    let saveButton: ButtonComponent | undefined;
    createRow.addText((text) => {
      text.inputEl.dataset.echoFocusKey = "new-habit-input";
      text.setPlaceholder(t("settings.habitPlaceholder")).setValue(this.newHabitDraft)
        .onChange((value) => {
          this.newHabitDraft = value;
          saveButton?.setDisabled(!value.trim());
        });
    });
    createRow.addButton((button) => {
      button.setButtonText(t("settings.saveHabit")).setCta().setDisabled(!this.newHabitDraft.trim()).onClick(async () => {
        let createdId: string | undefined;
        try {
          const created = createHabit(this.newHabitDraft, this.plugin.settings.habits);
          createdId = created.habitId;
          this.plugin.settings.habits.push(created);
          await this.plugin.saveSettings();
          this.reportStatus("habit-create", t("settings.habitAdded"));
          this.newHabitDraft = "";
          this.addingHabit = false;
          this.refreshPreserving("new-habit-input", "new-habit");
        } catch (error) {
          if (createdId) this.plugin.settings.habits = this.plugin.settings.habits.filter((habit) => habit.habitId !== createdId);
          this.reportStatus("habit-create", error instanceof Error ? error.message : String(error), true);
        }
      });
      saveButton = button;
    });
    createRow.addButton((button) => button.setButtonText(t("common.cancel")).onClick(() => {
      this.newHabitDraft = "";
      this.addingHabit = false;
      this.refreshPreserving("new-habit");
    }));
  }

  private populateHabitRowSetting(
    row: Setting,
    habit: HabitDefinition,
    habitStatusKey: string,
    onActionHolder: (holder: { habit: HabitDefinition; actionsEl: HTMLElement; statusKey: string }) => void,
  ): void {
    this.attachInlineStatus(row, habitStatusKey);
    if (habit.status !== "archived") {
      row.addText((text) => {
        text.inputEl.dataset.echoFocusKey = `habit-${habit.habitId}-name`;
        text.setValue(habit.label).onChange(async (value) => {
          try {
            const next = validateNewHabitLabel(value, this.plugin.settings.habits.filter((candidate) => candidate !== habit).map((candidate) => candidate.label));
            const previous = habit.label;
            habit.label = next;
            try {
              await this.plugin.saveSettings();
              this.reportStatus(habitStatusKey, t("settings.habitNameSaved"));
            } catch (error) {
              habit.label = previous;
              this.reportStatus(habitStatusKey, t("common.saveFailed", { error: error instanceof Error ? error.message : String(error) }), true);
            }
          } catch (error) { this.reportStatus(habitStatusKey, error instanceof Error ? error.message : String(error), true); }
        });
      });
    }

    const actionsEl = row.controlEl.createDiv({ cls: "echo-journal__habit-row-actions" });
    this.renderHabitActions(actionsEl, habit, this.habitCheckCounts.get(habit.habitId) ?? 0, habitStatusKey);
    onActionHolder({ habit, actionsEl, statusKey: habitStatusKey });
  }

  private renderHabitMicroControls(controlEl: HTMLElement, habit: HabitDefinition, habitStatusKey: string): void {
    const closeOtherTips = (exceptField?: HTMLElement): void => this.closeAllTips(exceptField);
    this.renderHabitMicroField(controlEl, {
      id: `echo-habit-${habit.habitId}-mini`,
      label: t("settings.habitMiniLabel"),
      tipTitle: t("settings.habitMiniTipTitle"),
      tipBody: t("settings.habitMiniTipBody"),
      placeholder: t("settings.habitMiniPlaceholder"),
      value: habit.miniGoal ?? "",
      maxLength: 80,
      closeOtherTips,
      onCommit: async (nextValue, rollbackInput) => {
        const previous = habit.miniGoal;
        habit.miniGoal = nextValue || undefined;
        try {
          await this.plugin.saveSettings();
          this.reportStatus(habitStatusKey, t("settings.habitDetailsSaved"));
        } catch (error) {
          habit.miniGoal = previous;
          rollbackInput(previous ?? "");
          this.reportStatus(habitStatusKey, t("common.saveFailed", { error: error instanceof Error ? error.message : String(error) }), true);
        }
      },
    });

    this.renderHabitMicroField(controlEl, {
      id: `echo-habit-${habit.habitId}-anchor`,
      label: t("settings.habitAnchorLabel"),
      tipTitle: t("settings.habitAnchorTipTitle"),
      tipBody: t("settings.habitAnchorTipBody"),
      placeholder: t("settings.habitAnchorPlaceholder"),
      value: habit.anchor ?? "",
      maxLength: 120,
      closeOtherTips,
      onCommit: async (nextValue, rollbackInput) => {
        const previous = habit.anchor;
        habit.anchor = nextValue || undefined;
        try {
          await this.plugin.saveSettings();
          this.reportStatus(habitStatusKey, t("settings.habitDetailsSaved"));
        } catch (error) {
          habit.anchor = previous;
          rollbackInput(previous ?? "");
          this.reportStatus(habitStatusKey, t("common.saveFailed", { error: error instanceof Error ? error.message : String(error) }), true);
        }
      },
    });
  }

  private populateExportSetting(exportSetting: Setting): void {
    exportSetting.addButton((button) => button.setButtonText(t("settings.exportCsv")).onClick(() => void this.export("csv")));
    exportSetting.addButton((button) => button.setButtonText(t("settings.exportJson")).onClick(() => void this.export("json")));
  }

  private syncSettingLayoutClasses(root: HTMLElement): void {
    const targets: HTMLElement[] = [];
    if (root.matches(".setting-item:not(.setting-item-heading, .echo-journal__declarative-block)")) {
      targets.push(root);
    }
    targets.push(...Array.from(root.querySelectorAll<HTMLElement>(".setting-item:not(.setting-item-heading, .echo-journal__declarative-block)")));
    for (const item of targets) {
      const shouldStack = Boolean(item.querySelector('input:not([type="checkbox"]), select, button'));
      item.classList.toggle("echo-journal__setting-stacked", shouldStack);
    }
  }

  private renderAiEchoSettings(container: HTMLElement, includeHeading = true): void {
    const ai = this.plugin.settings.aiEcho ?? defaultAiEchoSettings();
    this.plugin.settings.aiEcho = ai;
    const preset = getAiProviderPreset(ai.provider);

    if (includeHeading) {
      new Setting(container).setName(t("settings.aiHeading")).setHeading();
    }
    container.createEl("p", { text: t("settings.aiDesc"), cls: "echo-journal__muted" });

    new Setting(container)
      .setName(t("settings.aiEnabled"))
      .setDesc(t("settings.aiEnabledDesc"))
      .addToggle((toggle) => {
        toggle.toggleEl.dataset.echoFocusKey = "ai-echo-enabled";
        toggle.setValue(ai.enabled).onChange(async (value) => {
          ai.enabled = value;
          this.plugin.aiEchoes.clearCache();
          await this.plugin.saveSettings();
          this.refreshPreserving("ai-echo-enabled");
        });
      });

    if (!ai.enabled) return;

    const card = container.createEl("section", { cls: "echo-journal__ai-settings-card" });

    new Setting(card)
      .setName(t("settings.aiProvider"))
      .setDesc(t("settings.aiProviderDesc"))
      .addDropdown((dropdown) => {
        dropdown.selectEl.dataset.echoFocusKey = "ai-provider";
        for (const item of AI_PROVIDER_PRESETS) {
          dropdown.addOption(item.id, item.label);
        }
        dropdown.setValue(ai.provider).onChange(async (value) => {
          const next = getAiProviderPreset(value as AiProviderId);
          ai.provider = next.id;
          ai.baseUrl = next.defaultBaseUrl;
          ai.model = next.defaultModel;
          this.plugin.aiEchoes.clearCache();
          this.inlineStatus.delete("ai-connection");
          await this.plugin.saveSettings();
          this.refreshPreserving("ai-provider");
        });
      });

    new Setting(card)
      .setName(t("settings.aiBaseUrl"))
      .setDesc(t("settings.aiBaseUrlDesc", { protocol: preset.protocol }))
      .addText((text) => {
        text.inputEl.type = "url";
        text.inputEl.autocomplete = "off";
        text.inputEl.spellcheck = false;
        text.inputEl.classList.add("echo-journal__mono-input");
        text.setPlaceholder(preset.defaultBaseUrl).setValue(ai.baseUrl);
        text.inputEl.addEventListener("change", () => void (async () => {
          const clean = text.getValue().trim().replace(/\/+$/, "");
          ai.baseUrl = clean || preset.defaultBaseUrl;
          this.plugin.aiEchoes.clearCache();
          await this.plugin.saveSettings();
        })());
      });

    let reasoningTipEl: HTMLElement | undefined;
    const updateReasoningTip = (modelName: string): void => {
      if (!reasoningTipEl) return;
      const trimmed = modelName.trim() || preset.defaultModel;
      const show = isReasoningModelName(trimmed);
      reasoningTipEl.hidden = !show;
      if (show) reasoningTipEl.setText(t("settings.aiReasoningTip", { model: trimmed }));
    };

    new Setting(card)
      .setName(t("settings.aiModel"))
      .setDesc(t("settings.aiModelDesc"))
      .addText((text) => {
        text.inputEl.autocomplete = "off";
        text.inputEl.spellcheck = false;
        text.inputEl.classList.add("echo-journal__mono-input");
        text.setPlaceholder(preset.defaultModel).setValue(ai.model);
        text.onChange((value) => updateReasoningTip(value));
        text.inputEl.addEventListener("change", () => void (async () => {
          const clean = text.getValue().trim();
          ai.model = clean || preset.defaultModel;
          updateReasoningTip(ai.model);
          this.plugin.aiEchoes.clearCache();
          await this.plugin.saveSettings();
        })());
      });

    reasoningTipEl = card.createDiv({
      cls: "echo-journal__ai-reasoning-tip",
      attr: { role: "note" },
    });
    updateReasoningTip(ai.model);

    let refreshIndexPanel: (() => Promise<void>) | undefined;

    let apiKeyInputEl: HTMLInputElement | undefined;
    const apiKeyRow = new Setting(card)
      .setName(t("settings.aiApiKey"))
      .setDesc(t("settings.aiApiKeyDesc"))
      .addText((text) => {
        apiKeyInputEl = text.inputEl;
        text.inputEl.type = "password";
        text.inputEl.autocomplete = "off";
        text.inputEl.spellcheck = false;
        text.inputEl.classList.add("echo-journal__mono-input");
        text.setPlaceholder(preset.requiresApiKey ? t("settings.aiApiKeyPlaceholder") : t("settings.aiApiKeyOptional"))
          .setValue(ai.apiKey);
        text.inputEl.addEventListener("change", () => void (async () => {
          ai.apiKey = text.getValue().trim();
          this.plugin.aiEchoes.clearCache();
          await this.plugin.saveSettings();
          await refreshIndexPanel?.();
        })());
      });
    apiKeyRow.controlEl.addClass("echo-journal__apikey-control");
    const toggleKeyBtn = apiKeyRow.controlEl.createEl("button", {
      cls: "echo-journal__icon-button echo-journal__apikey-toggle",
      attr: {
        type: "button",
        "aria-label": t("settings.aiApiKeyShow"),
        title: t("settings.aiApiKeyShow"),
        "aria-pressed": "false",
      },
    });
    setIcon(toggleKeyBtn, "eye");
    toggleKeyBtn.addEventListener("click", () => {
      if (!apiKeyInputEl) return;
      const revealing = apiKeyInputEl.type === "password";
      apiKeyInputEl.type = revealing ? "text" : "password";
      const label = revealing ? t("settings.aiApiKeyHide") : t("settings.aiApiKeyShow");
      toggleKeyBtn.setAttribute("aria-label", label);
      toggleKeyBtn.setAttribute("title", label);
      toggleKeyBtn.setAttribute("aria-pressed", String(revealing));
      toggleKeyBtn.empty();
      setIcon(toggleKeyBtn, revealing ? "eye-off" : "eye");
    });

    const testRow = new Setting(card).addButton((button) => {
      button.setButtonText(t("settings.aiTest")).setCta().onClick(async () => {
        if (preset.requiresApiKey && !ai.apiKey.trim()) {
          this.reportStatus("ai-connection", t("settings.aiTestMissingKey"), true);
          return;
        }
        button.setDisabled(true).setButtonText(t("settings.aiTesting"));
        this.reportStatus("ai-connection", t("settings.aiTesting"));
        const result = await this.plugin.aiEchoes.testConnection(ai);
        button.setDisabled(false).setButtonText(t("settings.aiTest"));
        if (result.ok) {
          this.reportStatus("ai-connection", t("settings.aiTestOk", { latency: result.latencyMs }));
          await refreshIndexPanel?.();
        } else {
          this.reportStatus("ai-connection", t("settings.aiTestFail", { error: result.error ?? "Unknown error" }), true);
        }
      });
    });
    this.attachInlineStatus(testRow, "ai-connection");

    card.createDiv({
      cls: "echo-journal__ai-token-notice",
      text: t("settings.aiTokenDisclosure"),
      attr: { role: "note" },
    });

    const featuresPanel = card.createDiv({ cls: "echo-journal__ai-features-panel" });
    new Setting(featuresPanel).setName(t("settings.aiFeaturesHeading")).setHeading();
    featuresPanel.createEl("p", {
      text: t("settings.aiFeaturesDesc"),
      cls: "echo-journal__muted echo-journal__ai-features-desc",
    });

    new Setting(featuresPanel)
      .setName(t("settings.aiFeatureEcho"))
      .setDesc(t("settings.aiFeatureEchoDesc"))
      .addToggle((toggle) => {
        toggle.toggleEl.dataset.echoFocusKey = "ai-feature-echo";
        toggle.setValue(ai.echoEnabled !== false).onChange(async (value) => {
          ai.echoEnabled = value;
          await this.plugin.saveSettings();
          this.refreshPreserving("ai-feature-echo");
        });
      });

    if (ai.echoEnabled !== false) {
      new Setting(featuresPanel)
        .setName(t("settings.aiAutoDrip"))
        .setDesc(t("settings.aiAutoDripDesc"))
        .addToggle((toggle) => {
          toggle.setValue(ai.autoBackgroundDrip !== false).onChange(async (value) => {
            ai.autoBackgroundDrip = value;
            await this.plugin.saveSettings();
          });
        });
    }

    new Setting(featuresPanel)
      .setName(t("settings.aiFeatureMood"))
      .setDesc(t("settings.aiFeatureMoodDesc"))
      .addToggle((toggle) => {
        toggle.toggleEl.dataset.echoFocusKey = "ai-feature-mood";
        toggle.setValue(ai.moodReflectionEnabled !== false).onChange(async (value) => {
          ai.moodReflectionEnabled = value;
          await this.plugin.saveSettings();
        });
      });

    new Setting(featuresPanel)
      .setName(t("settings.aiFeatureHabit"))
      .setDesc(t("settings.aiFeatureHabitDesc"))
      .addToggle((toggle) => {
        toggle.toggleEl.dataset.echoFocusKey = "ai-feature-habit";
        toggle.setValue(ai.habitReflectionEnabled !== false).onChange(async (value) => {
          ai.habitReflectionEnabled = value;
          await this.plugin.saveSettings();
        });
      });

    refreshIndexPanel = this.renderAiMemoryIndexPanel(card);
    void refreshIndexPanel();
  }

  private renderAiMemoryIndexPanel(card: HTMLElement): () => Promise<void> {
    const panel = card.createDiv({ cls: "echo-journal__ai-index-panel" });
    new Setting(panel).setName(t("settings.aiIndexHeading")).setHeading();
    panel.createEl("p", { text: t("settings.aiIndexDesc"), cls: "echo-journal__muted echo-journal__ai-index-desc" });
    const body = panel.createDiv({ cls: "echo-journal__ai-index-body" });

    let latestStats: AiIndexStats | undefined;
    let customStart: LocalDate = "";
    let customEnd: LocalDate = "";

    const renderBody = (stats: AiIndexStats, progress?: AiIndexProgress): void => {
      if (!panel.isConnected) return;
      body.empty();
      const kb = Math.max(0, Math.round(stats.cacheBytes / 1024));
      const statsText = stats.skippedTotal > 0
        ? t("settings.aiIndexStatsWithSkipped", {
          indexed: stats.indexedTotal,
          total: stats.eligibleTotal,
          skipped: stats.skippedTotal,
          kb,
        })
        : t("settings.aiIndexStats", {
          indexed: stats.indexedTotal,
          total: stats.eligibleTotal,
          kb,
        });
      body.createEl("p", { text: statsText, cls: "echo-journal__ai-index-stats" });

      const isRunning = progress ? progress.running : stats.running;
      if (!isRunning && stats.unindexedTotal > 50) {
        body.createEl("p", {
          text: t("settings.aiIndexLargeHint", { count: stats.unindexedTotal }),
          cls: "echo-journal__ai-index-hint",
        });
      } else if (!isRunning && stats.eligibleTotal > 0 && stats.unindexedTotal === 0) {
        body.createEl("p", {
          text: t("settings.aiIndexUpToDate"),
          cls: "echo-journal__muted echo-journal__ai-index-uptodate",
        });
      }

      if (progress && (progress.running || progress.paused || progress.processedInRun > 0)) {
        const progressWrap = body.createDiv({ cls: "echo-journal__ai-index-progress-wrap", attr: { role: "status", "aria-live": "polite" } });
        if (progress.totalInRun > 0) {
          const bar = progressWrap.createEl("progress", { cls: "echo-journal__ai-index-progress" });
          bar.max = progress.totalInRun;
          bar.value = progress.processedInRun;
        }
        const statusText = progress.running
          ? (progress.pausing
            ? t("settings.aiIndexPausing")
            : t("settings.aiIndexRunning", {
              processed: progress.processedInRun,
              total: progress.totalInRun,
              eta: this.formatAiEta(progress.etaSeconds),
            }))
          : progress.paused
            ? t("settings.aiIndexPaused", {
              processed: progress.processedInRun,
              total: progress.totalInRun,
            })
            : t("settings.aiIndexDone", {
              indexed: progress.indexedTotal,
              total: progress.eligibleTotal,
            });
        progressWrap.createEl("p", { text: statusText, cls: "echo-journal__ai-index-status" });
        if (progress.running) {
          progressWrap.createEl("p", { text: t("settings.aiIndexBgNote"), cls: "echo-journal__muted echo-journal__ai-index-bg-note" });
        }
        if (progress.lastError) {
          progressWrap.createEl("p", {
            text: t("settings.aiIndexError", { error: progress.lastError }),
            cls: "echo-journal__setting-inline-status is-error",
          });
        }
      }

      const actions = body.createDiv({ cls: "echo-journal__ai-index-actions" });
      if (isRunning) {
        const isPausing = progress?.pausing === true;
        const pauseBtn = actions.createEl("button", {
          text: isPausing ? t("settings.aiIndexPausingBtn") : t("settings.aiIndexPause"),
          cls: "mod-warning",
          attr: { type: "button" },
        });
        pauseBtn.disabled = isPausing;
        pauseBtn.addEventListener("click", () => {
          this.plugin.aiEchoes.pauseIndexing();
          new Notice(t("settings.aiIndexPausing"));
        });
        return;
      }

      const ready = this.plugin.aiEchoes.isConfigured();
      const startScope = (scope: AiIndexScope, range?: AiIndexCustomRange): void => {
        void this.plugin.aiEchoes.startIndexing(scope, range).then(() => refresh());
      };

      const yearBtn = actions.createEl("button", {
        text: t("settings.aiIndexLastYear", { count: stats.unindexedLastYear }),
        attr: { type: "button" },
      });
      yearBtn.disabled = !ready || stats.unindexedLastYear === 0;
      yearBtn.addEventListener("click", () => startScope("lastYear"));

      if (stats.unindexedTotal > 50) {
        const batchBtn = actions.createEl("button", {
          text: t("settings.aiIndexBatch50"),
          attr: { type: "button" },
        });
        batchBtn.disabled = !ready;
        batchBtn.addEventListener("click", () => startScope("batch50"));
      }

      const allBtn = actions.createEl("button", {
        text: t("settings.aiIndexAll", { count: stats.unindexedTotal }),
        attr: { type: "button" },
      });
      allBtn.disabled = !ready || stats.unindexedTotal === 0;
      allBtn.addEventListener("click", () => startScope("all"));

      const clearBtn = actions.createEl("button", {
        text: t("settings.aiIndexClear"),
        attr: { type: "button" },
      });
      clearBtn.disabled = stats.cacheBytes === 0 && stats.indexedTotal === 0 && stats.skippedTotal === 0;
      clearBtn.addEventListener("click", () => void (async () => {
        const confirmed = await new Promise<boolean>((resolve) => new ConfirmActionModal(this.plugin.app, {
          title: t("settings.confirmClearAiTitle"),
          message: tn("settings.confirmClearAiDescOne", "settings.confirmClearAiDesc", stats.indexedTotal),
          confirmLabel: t("settings.confirmClearAiAction"),
          warning: true,
          resolve,
        }).open());
        if (!confirmed) return;
        await this.plugin.aiEchoes.clearAllCache();
        new Notice(t("settings.aiIndexCleared"));
        await refresh();
      })());

      // Custom date range selector
      if (stats.eligibleTotal > 0) {
        const today = todayLocal();
        if (!customStart) customStart = stats.oldestDate ?? today;
        if (!customEnd) customEnd = stats.newestDate ?? today;

        const rangeBox = body.createDiv({ cls: "echo-journal__ai-custom-range" });
        rangeBox.createSpan({ text: t("settings.aiIndexCustomLabel"), cls: "echo-journal__ai-custom-range-label" });
        const inputs = rangeBox.createDiv({ cls: "echo-journal__ai-custom-range-controls" });
        const startInput = inputs.createEl("input", {
          type: "date",
          value: customStart,
          attr: { "aria-label": t("common.startDate") },
        });
        inputs.createSpan({ text: "—", cls: "echo-journal__muted" });
        const endInput = inputs.createEl("input", {
          type: "date",
          value: customEnd,
          attr: { "aria-label": t("common.endDate") },
        });
        const customBtn = inputs.createEl("button", {
          text: t("settings.aiIndexCustomBtn", { count: stats.unindexedTotal }),
          attr: { type: "button" },
        });

        const updateCustomCount = async (): Promise<void> => {
          const s = startInput.value;
          const e = endInput.value;
          if (!s || !e || s > e) {
            customBtn.setText(t("settings.aiIndexCustomInvalid"));
            customBtn.disabled = true;
            return;
          }
          customStart = s;
          customEnd = e;
          const count = await this.plugin.aiEchoes.countUnindexedInRange({ start: s, end: e });
          if (!customBtn.isConnected) return;
          customBtn.setText(t("settings.aiIndexCustomBtn", { count }));
          customBtn.disabled = !ready || count === 0;
        };

        startInput.addEventListener("change", () => void updateCustomCount());
        endInput.addEventListener("change", () => void updateCustomCount());
        customBtn.addEventListener("click", () => {
          if (startInput.value && endInput.value && startInput.value <= endInput.value) {
            startScope("custom", { start: startInput.value, end: endInput.value });
          }
        });
        void updateCustomCount();
      }
    };

    const refresh = async (): Promise<void> => {
      if (!panel.isConnected) return;
      latestStats = await this.plugin.aiEchoes.getIndexStats();
      renderBody(latestStats, latestStats.progress);
    };

    this.aiProgressUnsubscribe = this.plugin.aiEchoes.onProgress((progress) => {
      if (!panel.isConnected) return;
      if (latestStats) {
        latestStats = {
          ...latestStats,
          indexedTotal: progress.indexedTotal,
          skippedTotal: progress.skippedTotal,
          eligibleTotal: progress.eligibleTotal,
          unindexedTotal: Math.max(0, progress.eligibleTotal - progress.indexedTotal - progress.skippedTotal),
          running: progress.running,
          progress,
        };
        renderBody(latestStats, progress);
      } else {
        void refresh();
      }
      if (!progress.running) {
        void refresh();
      }
    });

    return refresh;
  }

  private formatAiEta(seconds: number): string {
    const safe = Math.max(1, Math.round(seconds));
    if (safe < 60) return t("settings.aiEtaSeconds", { seconds: safe });
    const minutes = Math.floor(safe / 60);
    const rem = safe % 60;
    return t("settings.aiEtaMinutes", { minutes, seconds: rem });
  }

  private renderReportSettings(container: HTMLElement): void {
    new Setting(container).setName(t("settings.reportHeading")).setHeading();
    container.createEl("p", { text: t("settings.reportDesc"), cls: "echo-journal__muted" });

    const moodCard = container.createEl("section", { cls: "echo-journal__report-settings-card" });
    new Setting(moodCard).setName(t("settings.moodReportPalette")).setHeading();
    moodCard.createEl("p", { text: t("settings.moodReportPaletteDesc"), cls: "echo-journal__muted" });
    const choices = moodCard.createDiv({ cls: "echo-journal__report-palette-options" });
    for (const [value, label] of [["default", t("settings.reportPaletteDefault")], ["mood", t("settings.reportPaletteMood")]] as const) {
      const button = choices.createEl("button", { text: label, attr: { type: "button", "aria-pressed": String(this.plugin.settings.reportMoodPalette === value) } });
      button.addEventListener("click", () => { void (async () => {
        const previous = this.plugin.settings.reportMoodPalette;
        this.plugin.settings.reportMoodPalette = value;
        try {
          await this.plugin.saveSettings();
          this.reportStatus("report-palette", t("settings.reportPaletteSaved"));
          this.refreshPreserving("report-palette");
        } catch (error) {
          this.plugin.settings.reportMoodPalette = previous;
          this.reportStatus("report-palette", t("common.saveFailed", { error: error instanceof Error ? error.message : String(error) }), true);
        }
      })(); });
      if (value === this.plugin.settings.reportMoodPalette) button.dataset.echoFocusKey = "report-palette";
    }
    const moodColors = this.plugin.settings.reportMoodPalette === "mood"
      ? sortedMoods(this.plugin.settings.moodAppearance).map((mood) => mood.color)
      : [...DEFAULT_REPORT_MOOD_COLORS];
    const preview = moodCard.createDiv({ cls: "echo-journal__report-color-preview", attr: { "aria-label": t("settings.palettePreview") } });
    for (const color of moodColors) {
      const swatch = preview.createSpan({ cls: "echo-journal__report-color-swatch" });
      swatch.style.setProperty("--echo-preview-color", color);
    }
    moodCard.createEl("p", { text: t("settings.contrastWarning"), cls: "echo-journal__muted echo-journal__contrast-note" });
    const paletteStatus = new Setting(moodCard);
    this.attachInlineStatus(paletteStatus, "report-palette");

    const habitCard = container.createEl("section", { cls: "echo-journal__report-settings-card" });
    new Setting(habitCard).setName(t("settings.habitReportColors")).setHeading();
    habitCard.createEl("p", { text: t("settings.habitReportColorsDesc"), cls: "echo-journal__muted" });
    for (const habit of [...this.plugin.settings.habits].sort((a, b) => a.order - b.order)) {
      const row = habitCard.createDiv({ cls: "echo-journal__habit-color-row" });
      const identity = row.createDiv({ cls: "echo-journal__habit-color-identity" });
      const swatch = identity.createSpan({ cls: "echo-journal__report-color-swatch" });
      const current = habitReportColor(habit.habitId, this.plugin.settings.habitReportColors);
      swatch.style.setProperty("--echo-preview-color", current);
      identity.createSpan({ text: habit.label });
      const controls = row.createDiv({ cls: "echo-journal__habit-color-controls" });
      const picker = controls.createEl("input", { type: "color", value: current, attr: { "aria-label": `${t("settings.changeColor")}：${habit.label}` } });
      picker.dataset.echoFocusKey = `habit-color-${habit.habitId}`;
      picker.addEventListener("change", () => { void (async () => {
        const previous = this.plugin.settings.habitReportColors[habit.habitId];
        this.plugin.settings.habitReportColors[habit.habitId] = picker.value;
        try {
          await this.plugin.saveSettings();
          this.reportStatus(`habit-color-${habit.habitId}`, t("settings.habitColorSaved"));
          this.refreshPreserving(`habit-color-${habit.habitId}`);
        } catch (error) {
          if (previous) this.plugin.settings.habitReportColors[habit.habitId] = previous;
          else delete this.plugin.settings.habitReportColors[habit.habitId];
          this.reportStatus(`habit-color-${habit.habitId}`, t("common.saveFailed", { error: error instanceof Error ? error.message : String(error) }), true);
        }
      })(); });
      const reset = controls.createEl("button", { text: t("settings.resetColor"), attr: { type: "button" } });
      reset.disabled = this.plugin.settings.habitReportColors[habit.habitId] === undefined;
      reset.addEventListener("click", () => { void (async () => {
        const previous = this.plugin.settings.habitReportColors[habit.habitId];
        delete this.plugin.settings.habitReportColors[habit.habitId];
        try {
          await this.plugin.saveSettings();
          picker.value = defaultHabitReportColor(habit.habitId);
          this.refreshPreserving(`habit-color-${habit.habitId}`);
        } catch (error) {
          if (previous) this.plugin.settings.habitReportColors[habit.habitId] = previous;
          this.reportStatus(`habit-color-${habit.habitId}`, t("common.saveFailed", { error: error instanceof Error ? error.message : String(error) }), true);
        }
      })(); });
      const status = new Setting(row);
      this.attachInlineStatus(status, `habit-color-${habit.habitId}`);
    }
    if (this.plugin.settings.habits.length) {
      const resetAll = habitCard.createEl("button", { text: t("settings.resetAllColors"), attr: { type: "button" } });
      resetAll.disabled = Object.keys(this.plugin.settings.habitReportColors).length === 0;
      resetAll.addEventListener("click", () => { void (async () => {
        const previous = { ...this.plugin.settings.habitReportColors };
        this.plugin.settings.habitReportColors = {};
        try { await this.plugin.saveSettings(); this.refreshPreserving("report-palette"); }
        catch (error) {
          this.plugin.settings.habitReportColors = previous;
          this.reportStatus("report-palette", t("common.saveFailed", { error: error instanceof Error ? error.message : String(error) }), true);
        }
      })(); });
    }
  }

  private renderHealthSection(container: HTMLElement): void {
    new Setting(container).setName(t("health.heading")).setHeading();
    container.createEl("p", { text: t("health.description"), cls: "echo-journal__muted" });
    const section = container.createDiv({ cls: "echo-journal__health", attr: { "aria-label": t("health.heading") } });
    const controls = section.createDiv({ cls: "echo-journal__health-controls" });
    const run = controls.createEl("button", {
      text: this.healthResult ? t("health.rerun") : t("health.run"),
      attr: { type: "button", "data-echo-focus-key": "health-run" },
    });
    run.disabled = this.healthState === "scanning" || this.healthState === "exporting";
    run.addEventListener("click", () => void this.runHealthScan());
    if (this.healthState === "scanning") {
      const cancel = controls.createEl("button", { text: t("health.cancelScan"), attr: { type: "button" } });
      cancel.addEventListener("click", () => {
        this.healthController?.cancel();
        this.announce(t("health.cancelRequested"));
      });
    }
    const exportButton = controls.createEl("button", { text: this.healthState === "exporting" ? t("health.exporting") : t("health.export"), attr: { type: "button" } });
    exportButton.disabled = this.healthResult?.status !== "completed" || this.healthState === "scanning" || this.healthState === "exporting";
    exportButton.addEventListener("click", () => void this.confirmDiagnosticExport());

    this.healthProgressEl = section.createDiv({ cls: "echo-journal__health-progress", attr: { role: "status", "aria-live": "polite" } });
    this.updateHealthProgress();
    if (this.healthState === "canceled") this.healthProgressEl.setText(t("health.canceled"));
    else if (this.healthState === "failed") this.healthProgressEl.setText(t("health.failed"));
    else if (this.healthState === "exported") this.healthProgressEl.setText(t("health.exported", { path: this.healthExportPath }));
    else if (this.healthState === "export_failed") this.healthProgressEl.setText(t("health.exportFailed", { error: this.healthExportError }));
    if (!this.healthResult) {
      if (this.healthState === "idle") this.healthProgressEl.setText(t("health.notRun"));
      return;
    }
    this.renderHealthResult(section, this.healthResult);
  }

  private updateHealthProgress(): void {
    if (!this.healthProgressEl || this.healthState !== "scanning") return;
    const progress = this.healthProgress;
    this.healthProgressEl.setText(progress
      ? t("health.progress", { stage: t(`health.stage.${progress.stage}` as TranslationKey), checked: progress.checked, total: progress.total })
      : t("health.scanning"));
  }

  private renderHealthResult(parent: HTMLElement, result: HealthScanResult): void {
    const summary = parent.createDiv({ cls: "echo-journal__health-summary" });
    summary.createEl("strong", { text: result.status === "completed" && result.issues.length === 0 ? t("health.healthy") : t("health.completed") });
    summary.createSpan({ text: t("health.summaryFiles", { count: result.managedFileCount }) });
    summary.createSpan({ text: t("health.summaryCounts", {
      errors: result.issueCounts.error + result.issueCounts.blocked + result.issueCounts.scan_failed,
      warnings: result.issueCounts.warning, info: result.issueCounts.info,
    }) });
    summary.createEl("time", { text: new Date(result.completedAt).toLocaleString(), attr: { datetime: result.completedAt } });
    if (!result.issues.length) return;

    const filters = parent.createDiv({ cls: "echo-journal__health-filters" });
    const severityLabel = filters.createEl("label"); severityLabel.createSpan({ text: t("health.severityFilter") });
    const severity = severityLabel.createEl("select");
    for (const [value, label] of [["all", t("health.allIssues")], ["error", t("health.onlyErrors")], ["warning", t("health.onlyWarnings")]] as const) severity.createEl("option", { value, text: label });
    severity.value = this.healthSeverityFilter;
    severity.addEventListener("change", () => { this.healthSeverityFilter = severity.value as typeof this.healthSeverityFilter; this.refreshPreserving("health-run"); });
    const typeLabel = filters.createEl("label"); typeLabel.createSpan({ text: t("health.typeFilter") });
    const type = typeLabel.createEl("select");
    type.createEl("option", { value: "all", text: t("health.allTypes") });
    for (const code of [...new Set(result.issues.map((item) => item.code))].sort()) type.createEl("option", { value: code, text: `${code} · ${t(HEALTH_TITLE_KEYS[code])}` });
    type.value = this.healthTypeFilter;
    type.addEventListener("change", () => { this.healthTypeFilter = type.value as typeof this.healthTypeFilter; this.refreshPreserving("health-run"); });

    const visible = result.issues.filter((item) => {
      const severityMatch = this.healthSeverityFilter === "all"
        || this.healthSeverityFilter === "warning" && item.severity === "warning"
        || this.healthSeverityFilter === "error" && ["error", "blocked", "scan_failed"].includes(item.severity);
      return severityMatch && (this.healthTypeFilter === "all" || item.code === this.healthTypeFilter);
    });
    const groups = parent.createDiv({ cls: "echo-journal__health-issues" });
    if (!visible.length) groups.createEl("p", { text: t("health.noMatchingIssues"), cls: "echo-journal__muted" });
    for (const item of visible) this.renderHealthIssue(groups, item);
  }

  private renderHealthIssue(parent: HTMLElement, item: HealthIssue): void {
    const details = parent.createEl("details", { cls: `echo-journal__health-issue is-${item.severity}` });
    const summary = details.createEl("summary");
    summary.createSpan({ text: item.severity.toUpperCase(), cls: "echo-journal__health-severity" });
    summary.createSpan({ text: t(HEALTH_TITLE_KEYS[item.code]), cls: "echo-journal__health-title" });
    summary.createEl("code", { text: item.code });
    const body = details.createDiv({ cls: "echo-journal__health-issue-body" });
    body.createEl("p", { text: t(HEALTH_IMPACT_KEYS[item.severity]) });
    body.createEl("p", { text: t("health.affected", { count: item.objectCount }) });
    if (item.dates?.length) body.createEl("p", { text: `${t("health.localDates")}: ${item.dates.join(", ")}` });
    if (item.habitIds?.length) body.createEl("p", { text: `${t("health.localHabitIds")}: ${item.habitIds.join(", ")}` });
    if (item.entryTypes?.length) body.createEl("p", { text: `${t("health.entryTypes")}: ${item.entryTypes.join(", ")}` });
    if (item.field) body.createEl("p", { text: t("health.fieldDetail", { field: item.field.category, expected: item.field.expectedType, actual: item.field.actualType }) });
    if (item.paths?.length) {
      const list = body.createEl("ul", { cls: "echo-journal__health-paths" });
      for (const path of [...new Set(item.paths)]) {
        const row = list.createEl("li");
        const local = row.createDiv({ cls: "echo-journal__health-path-local" });
        local.createEl("code", { text: path });
        const candidate = item.candidates?.find((value) => value.path === path);
        if (candidate) local.createSpan({
          text: t("health.candidateState", {
            entryType: candidate.entryType,
            body: t(candidate.hasBody ? "health.present" : "health.absent"),
            mood: t(candidate.hasMood ? "health.present" : "health.absent"),
            habits: t(candidate.hasHabits ? "health.present" : "health.absent"),
          }),
          cls: "echo-journal__muted",
        });
        const file = this.plugin.app.vault.getAbstractFileByPath(path);
        if (file instanceof TFile) {
          const open = row.createEl("button", { text: t("health.openFile"), attr: { type: "button" } });
          open.addEventListener("click", () => void this.plugin.app.workspace.getLeaf(false).openFile(file));
        }
      }
    }
    body.createEl("p", { text: t("health.manualRecommendation"), cls: "echo-journal__muted" });
    if (item.code === "DUPLICATE_JOURNAL_DATE") body.createEl("p", { text: t("health.noAutomaticMerge"), cls: "echo-journal__muted" });
  }

  private async runHealthScan(): Promise<void> {
    if (this.healthState === "scanning") return;
    this.healthState = "scanning";
    this.healthResult = undefined;
    this.healthProgress = undefined;
    this.healthSeverityFilter = "all";
    this.healthTypeFilter = "all";
    this.healthExportPath = "";
    this.healthExportError = "";
    this.healthController = this.plugin.health.createController();
    this.refreshPreserving("health-run");
    const result = await this.plugin.health.scan(this.healthController, (progress) => {
      this.healthProgress = progress;
      this.updateHealthProgress();
    });
    this.healthResult = result;
    this.healthController = undefined;
    this.healthState = result.status === "completed" ? "completed" : result.status === "canceled" ? "canceled" : "failed";
    this.refreshPreserving("health-run");
  }

  private async confirmDiagnosticExport(): Promise<void> {
    if (this.healthResult?.status !== "completed") return;
    const confirmed = await new Promise<boolean>((resolve) => new DiagnosticExportConfirmModal(this.plugin.app, resolve).open());
    if (!confirmed) return;
    this.healthState = "exporting";
    this.refreshPreserving("health-run");
    try {
      this.healthExportPath = await this.plugin.diagnosticExporter.export(this.healthResult, apiVersion);
      this.healthState = "exported";
      this.healthExportError = "";
    } catch (error) {
      this.healthState = "export_failed";
      this.healthExportError = error instanceof Error ? error.message : String(error);
    }
    this.refreshPreserving("health-run");
  }

  private async export(format: "csv" | "json"): Promise<void> {
    try {
      const path = await this.plugin.exporter.export(format);
      new Notice(t("settings.exported", { path }));
    } catch (error) { new Notice(t("common.exportFailed", { error: error instanceof Error ? error.message : String(error) })); }
  }

  private renderHabitActions(
    actionsEl: HTMLElement,
    habit: HabitDefinition,
    checkedCount: number,
    statusKey: string,
  ): void {
    actionsEl.empty();
    if (habit.status === "archived") {
      const restoreBtn = new ButtonComponent(actionsEl);
      restoreBtn.buttonEl.dataset.echoFocusKey = `habit-${habit.habitId}-restore`;
      restoreBtn.setButtonText(t("settings.restoreHabit"));
      restoreBtn.setDisabled(countCurrentlyActive(this.plugin.settings.habits) >= MAX_ACTIVE_HABITS);
      restoreBtn.onClick(() => void this.restoreHabitDirectly(habit, statusKey));
    } else if (checkedCount > 0) {
      const archiveBtn = new ButtonComponent(actionsEl);
      archiveBtn.buttonEl.dataset.echoFocusKey = `habit-${habit.habitId}-archive`;
      archiveBtn.setButtonText(t("settings.archive"));
      archiveBtn.onClick(() => void this.archiveHabitWithConfirm(habit, statusKey));
    }
    const deleteBtn = new ButtonComponent(actionsEl);
    deleteBtn.buttonEl.dataset.echoFocusKey = `habit-${habit.habitId}-delete`;
    deleteBtn.setButtonText(t("settings.deleteHabit"));
    deleteBtn.buttonEl.addClass("mod-warning");
    deleteBtn.onClick(() => void this.deleteHabitWithConfirm(habit, statusKey, deleteBtn));
  }

  private async archiveHabitDirectly(habit: HabitDefinition, statusKey: string): Promise<void> {
    const previous = { ...habit };
    Object.assign(habit, archiveHabit(habit));
    try {
      await this.plugin.saveSettings();
      this.reportStatus(statusKey, t("settings.habitArchived"));
    } catch (error) {
      Object.assign(habit, previous);
      this.reportStatus(statusKey, t("common.saveFailed", { error: error instanceof Error ? error.message : String(error) }), true);
    }
    this.refreshPreserving(`habit-${habit.habitId}-delete`, "new-habit");
  }

  private async restoreHabitDirectly(habit: HabitDefinition, statusKey: string): Promise<void> {
    const previous = { ...habit };
    try {
      Object.assign(habit, restoreHabit(habit, this.plugin.settings.habits));
      await this.plugin.saveSettings();
      this.reportStatus(statusKey, t("settings.habitRestored"));
      this.refreshPreserving(`habit-${habit.habitId}-name`, "new-habit");
    } catch (error) {
      Object.assign(habit, previous);
      this.reportStatus(statusKey, error instanceof Error ? error.message : String(error), true);
    }
  }

  private async archiveHabitWithConfirm(habit: HabitDefinition, statusKey: string): Promise<void> {
    const confirmed = await new Promise<boolean>((resolve) => new ConfirmActionModal(this.plugin.app, {
      title: t("settings.confirmArchiveTitle", { habit: habit.label }),
      message: t("settings.confirmArchiveDesc"),
      confirmLabel: t("settings.confirmArchiveAction"),
      warning: true,
      resolve,
    }).open());
    if (!confirmed) return;
    await this.archiveHabitDirectly(habit, statusKey);
  }

  private async deleteHabitWithConfirm(habit: HabitDefinition, statusKey: string, deleteBtn: ButtonComponent): Promise<void> {
    if (this.deletingHabitIds.has(habit.habitId)) return;
    this.deletingHabitIds.add(habit.habitId);
    try {
      const freshCounts = await this.plugin.journals.countHabitCheckIns().catch(() => this.habitCheckCounts);
      this.habitCheckCounts = freshCounts;
      const liveCount = freshCounts.get(habit.habitId) ?? 0;

      let title: string;
      let message: string;
      let confirmLabel: string;
      let secondaryAction: { label: string; cta?: boolean; onChoose: () => void | Promise<void> } | undefined;

      if (habit.status === "archived") {
        title = t("settings.confirmDeleteUsedTitle", { habit: habit.label });
        message = liveCount > 0
          ? tn("settings.confirmDeleteArchivedDescOne", "settings.confirmDeleteArchivedDesc", liveCount)
          : t("settings.confirmDeleteUnusedDesc");
        confirmLabel = liveCount > 0 ? t("settings.confirmDeleteAction") : t("settings.confirmDeleteUnusedAction");
      } else if (liveCount === 0) {
        title = t("settings.confirmDeleteUnusedTitle", { habit: habit.label });
        message = t("settings.confirmDeleteUnusedDesc");
        confirmLabel = t("settings.confirmDeleteUnusedAction");
      } else {
        title = t("settings.confirmDeleteUsedTitle", { habit: habit.label });
        message = tn("settings.confirmDeleteUsedDescOne", "settings.confirmDeleteUsedDesc", liveCount);
        confirmLabel = t("settings.confirmDeleteAction");
        secondaryAction = {
          label: t("settings.archiveInsteadAction"),
          cta: true,
          onChoose: () => this.archiveHabitDirectly(habit, statusKey),
        };
      }

      const confirmed = await new Promise<boolean>((resolve) => new ConfirmActionModal(this.plugin.app, {
        title,
        message,
        confirmLabel,
        warning: true,
        secondaryAction,
        resolve,
      }).open());
      if (!confirmed) return;

      deleteBtn.setDisabled(true);
      deleteBtn.setButtonText(t("settings.deletingHabit"));
      this.announce(t("settings.deletingHabit"));
      try {
        await this.plugin.deleteHabit(habit.habitId);
        this.habitCheckCounts.delete(habit.habitId);
        this.reportStatus("habit-create", t("settings.habitDeleted"));
        this.refreshPreserving("new-habit");
      } catch (error) {
        deleteBtn.setDisabled(false);
        deleteBtn.setButtonText(t("settings.deleteHabit"));
        this.reportStatus(statusKey, t("common.saveFailed", { error: error instanceof Error ? error.message : String(error) }), true);
      }
    } finally {
      this.deletingHabitIds.delete(habit.habitId);
    }
  }

  private renderHabitMicroField(
    parent: HTMLElement,
    options: {
      id: string;
      label: string;
      tipTitle: string;
      tipBody: string;
      placeholder: string;
      value: string;
      maxLength: number;
      closeOtherTips: (except?: HTMLElement) => void;
      onCommit: (nextValue: string, rollback: (value: string) => void) => Promise<void>;
    },
  ): void {
    const field = parent.createDiv({ cls: "echo-journal__habit-micro-field" });
    const labelRow = field.createDiv({ cls: "echo-journal__habit-micro-label-row" });
    labelRow.createEl("label", {
      text: options.label,
      cls: "echo-journal__habit-micro-label",
      attr: { for: options.id },
    });
    const tipId = `${options.id}-tip`;
    const tipBtn = labelRow.createEl("button", {
      text: "!",
      cls: "echo-journal__info-tip-btn",
      attr: {
        type: "button",
        "aria-label": t("settings.habitTipAria", { label: options.label }),
        "aria-expanded": "false",
        "aria-describedby": tipId,
      },
    });
    const popover = field.createDiv({
      cls: "echo-journal__info-tip-popover",
      attr: { id: tipId, role: "tooltip" },
    });
    popover.createEl("strong", { text: options.tipTitle });
    popover.createSpan({ text: options.tipBody });

    tipBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      const willOpen = !field.classList.contains("is-tip-open");
      options.closeOtherTips(willOpen ? field : undefined);
      field.classList.toggle("is-tip-open", willOpen);
      tipBtn.setAttribute("aria-expanded", String(willOpen));
    });

    const input = field.createEl("input", {
      type: "text",
      attr: {
        id: options.id,
        placeholder: options.placeholder,
        maxlength: String(options.maxLength),
      },
    });
    input.value = options.value;
    input.addEventListener("change", () => {
      const next = input.value.trim().slice(0, options.maxLength);
      void options.onCommit(next, (fallback) => {
        input.value = fallback;
      });
    });
  }
}
