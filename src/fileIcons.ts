import * as vscode from "vscode";
import * as path from "node:path";
import * as nodeFs from "node:fs";
import type { FileIconView } from "./chat/protocol.ts";

interface IconDefinition {
  fontCharacter?: string;
  fontColor?: string;
  iconPath?: string;
}

interface IconThemeDocument {
  iconDefinitions: Record<string, IconDefinition>;
  file?: string;
  fileExtensions?: Record<string, string>;
  fileNames?: Record<string, string>;
  languageIds?: Record<string, string>;
  folder?: string;
  folderExpanded?: string;
  rootFolder?: string;
  rootFolderExpanded?: string;
  folderNames?: Record<string, string>;
  fonts?: { id: string; src: { path: string }[] }[];
  light?: {
    file?: string;
    fileExtensions?: Record<string, string>;
    fileNames?: Record<string, string>;
    languageIds?: Record<string, string>;
    folder?: string;
    folderExpanded?: string;
    rootFolder?: string;
    rootFolderExpanded?: string;
    folderNames?: Record<string, string>;
  };
}

type LoadedTheme = {
  themeId: string;
  root: vscode.Uri;
  doc: IconThemeDocument;
  fontFamily: string | undefined;
  fontWebviewUrl: string | undefined;
  light: boolean;
};

let loaded: LoadedTheme | undefined;

function isLightWorkbench(): boolean {
  const kind = vscode.window?.activeColorTheme?.kind;
  return kind === vscode.ColorThemeKind.Light;
}

function builtinThemeRoot(folderName: string): vscode.Uri | undefined {
  const appRoot = vscode.env?.appRoot;
  if (!appRoot) {
    return undefined;
  }
  return vscode.Uri.joinPath(vscode.Uri.file(appRoot), "extensions", folderName);
}

function resolveThemeExtension(themeId: string | undefined): { root: vscode.Uri; relativeJson: string } | undefined {
  const id = themeId && themeId.length > 0 ? themeId : "vs-seti";
  for (const extension of vscode.extensions?.all ?? []) {
    const themes = (extension.packageJSON as { contributes?: { iconThemes?: { id: string; path: string }[] } })
      .contributes?.iconThemes;
    if (!themes) {
      continue;
    }
    const match = themes.find((theme) => theme.id === id);
    if (match) {
      return { root: extension.extensionUri, relativeJson: match.path.replace(/^\.\//, "") };
    }
  }
  if (id === "vs-seti") {
    const root = builtinThemeRoot("theme-seti");
    return root ? { root, relativeJson: "icons/vs-seti-icon-theme.json" } : undefined;
  }
  if (id === "vs-minimal") {
    const root = builtinThemeRoot("theme-defaults");
    return root ? { root, relativeJson: "fileicons/vs_minimal-icon-theme.json" } : undefined;
  }
  return undefined;
}

function loadThemeDocument(themeRef: { root: vscode.Uri; relativeJson: string }): IconThemeDocument | undefined {
  const jsonPath = vscode.Uri.joinPath(themeRef.root, themeRef.relativeJson);
  try {
    const raw = nodeFs.readFileSync(jsonPath.fsPath, "utf8");
    return JSON.parse(raw) as IconThemeDocument;
  } catch {
    return undefined;
  }
}

function ensureLoaded(webviewUri: (uri: vscode.Uri) => string): LoadedTheme | undefined {
  const themeId = vscode.workspace.getConfiguration("workbench").get<string>("iconTheme") ?? "vs-seti";
  if (loaded && loaded.themeId === themeId && loaded.light === isLightWorkbench()) {
    return loaded;
  }
  const ref = resolveThemeExtension(themeId);
  if (!ref) {
    loaded = undefined;
    return undefined;
  }
  const doc = loadThemeDocument(ref);
  if (!doc?.iconDefinitions) {
    loaded = undefined;
    return undefined;
  }
  const jsonDir = path.dirname(ref.relativeJson);
  const themeRoot = jsonDir === "." ? ref.root : vscode.Uri.joinPath(ref.root, jsonDir);
  const font = doc.fonts?.[0];
  const fontPath = font?.src?.[0]?.path;
  const fontFamily = font ? `file-icon-theme-${font.id}` : undefined;
  const fontWebviewUrl =
    fontFamily && fontPath
      ? webviewUri(vscode.Uri.joinPath(themeRoot, fontPath.replace(/^\.\//, "")))
      : undefined;
  loaded = {
    themeId,
    root: themeRoot,
    doc,
    fontFamily,
    fontWebviewUrl,
    light: isLightWorkbench(),
  };
  return loaded;
}

/** Extra `<style>` for webviews so font-based file icon themes render. */
export function fileIconThemeStyle(webviewUri: (uri: vscode.Uri) => string): string {
  const theme = ensureLoaded(webviewUri);
  if (!theme?.fontFamily || !theme.fontWebviewUrl) {
    return "";
  }
  return `@font-face{font-family:"${theme.fontFamily}";src:url("${theme.fontWebviewUrl}") format("woff");font-weight:normal;font-style:normal;font-display:block;}`;
}

function themeSlice(theme: LoadedTheme): IconThemeDocument {
  if (!theme.light || !theme.doc.light) {
    return theme.doc;
  }
  return { ...theme.doc, ...theme.doc.light };
}

function pickDefinitionId(
  theme: LoadedTheme,
  resource: vscode.Uri,
  isDirectory: boolean,
): string | undefined {
  const slice = themeSlice(theme);
  const name = path.basename(resource.fsPath);
  if (isDirectory) {
    const byName = slice.folderNames?.[name];
    if (byName) {
      return byName;
    }
    if (!resource.fsPath.includes(path.sep) || path.basename(path.dirname(resource.fsPath)) === "") {
      return slice.rootFolder ?? slice.folder;
    }
    return slice.folder;
  }
  const byFileName = slice.fileNames?.[name.toLowerCase()] ?? slice.fileNames?.[name];
  if (byFileName) {
    return byFileName;
  }
  const ext = path.extname(name).slice(1).toLowerCase();
  if (ext) {
    const compound = `${ext.toLowerCase()}`;
    const fromExt = slice.fileExtensions?.[compound] ?? slice.fileExtensions?.[name.slice(name.indexOf(".") + 1)];
    if (fromExt) {
      return fromExt;
    }
  }
  return slice.file;
}

export function resolveFileIconView(
  resource: vscode.Uri,
  isDirectory: boolean,
  webviewUri: (uri: vscode.Uri) => string,
): FileIconView | undefined {
  const theme = ensureLoaded(webviewUri);
  if (!theme) {
    return undefined;
  }
  const definitionId = pickDefinitionId(theme, resource, isDirectory);
  if (!definitionId) {
    return undefined;
  }
  const definition = theme.doc.iconDefinitions[definitionId];
  if (!definition) {
    return undefined;
  }
  if (definition.iconPath) {
    const iconUri = vscode.Uri.joinPath(theme.root, definition.iconPath.replace(/^\.\//, ""));
    return { url: webviewUri(iconUri) };
  }
  if (definition.fontCharacter && theme.fontFamily) {
    const character = definition.fontCharacter.startsWith("\\")
      ? String.fromCodePoint(Number.parseInt(definition.fontCharacter.slice(1), 16))
      : definition.fontCharacter;
    return {
      glyph: {
        fontFamily: theme.fontFamily,
        character,
        ...(definition.fontColor ? { color: definition.fontColor } : {}),
      },
    };
  }
  return undefined;
}

export function iconThemeResourceRoots(webviewUri: (uri: vscode.Uri) => string): vscode.Uri[] {
  const theme = ensureLoaded(webviewUri);
  return theme ? [theme.root] : [];
}