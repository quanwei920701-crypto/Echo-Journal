import { FuzzySuggestModal, TFolder, type App } from "obsidian";
import { getLocale, t } from "../i18n";

export class VaultFolderPickerModal extends FuzzySuggestModal<TFolder> {
  constructor(app: App, private readonly onChoose: (folder: TFolder) => void) {
    super(app);
    this.setPlaceholder(t("picker.folderPlaceholder"));
  }

  getItems(): TFolder[] {
    return this.app.vault.getAllLoadedFiles()
      .filter((entry): entry is TFolder => entry instanceof TFolder)
      .filter((folder) => folder.path !== "" && folder.path !== "/" && !folder.path.split("/").some((part) => part.startsWith(".")))
      .sort((left, right) => left.path.localeCompare(right.path, getLocale()));
  }

  getItemText(folder: TFolder): string {
    return folder.path;
  }

  onChooseItem(folder: TFolder): void {
    this.onChoose(folder);
  }
}
