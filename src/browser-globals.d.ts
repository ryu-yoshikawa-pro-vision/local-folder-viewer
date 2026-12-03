interface Window {
  marked?: {
    parse(text: string, options?: { gfm?: boolean; breaks?: boolean; async?: false }): string;
    lexer(
      text: string,
      options?: { gfm?: boolean },
    ): { type: string; raw: string; text?: string; depth?: number }[];
  };
  DOMPurify?: {
    removed?: unknown[];
    sanitize(
      text: string,
      options: {
        ALLOWED_TAGS: string[];
        ALLOWED_ATTR: string[];
        ALLOW_DATA_ATTR: boolean;
        ALLOW_ARIA_ATTR: boolean;
        SANITIZE_NAMED_PROPS: boolean;
        RETURN_DOM_FRAGMENT: true;
      },
    ): DocumentFragment;
  };
  hljs?: {
    getLanguage(language: string): unknown;
    highlight(text: string, options: { language: string; ignoreIllegals?: boolean }): { value: string };
  };
  JSZip?: {
    loadAsync(
      data: Uint8Array,
      options?: { createFolders?: boolean },
    ): Promise<{
      files: Record<
        string,
        {
          name: string;
          dir: boolean;
          unsafeOriginalName?: string;
          internalStream(type: 'uint8array'): ZipStream;
        }
      >;
    }>;
  };
  showDirectoryPicker?: (options: { mode: 'read' | 'readwrite' }) => Promise<FolderHandle>;
}
interface ZipStream {
  on(event: 'data', callback: (chunk: Uint8Array) => void): ZipStream;
  on(event: 'error', callback: (error: Error) => void): ZipStream;
  on(event: 'end', callback: () => void): ZipStream;
  resume(): ZipStream;
  pause(): ZipStream;
}
interface FolderHandle extends FileSystemDirectoryHandle {
  entries(): AsyncIterableIterator<[string, FileSystemHandle]>;
}

interface ViewerFileHandle {
  getFile(): Promise<File>;
  createWritable(options: { mode: 'exclusive' }): Promise<FileSystemWritableFileStream>;
  queryPermission?(options: { mode: 'readwrite' }): Promise<PermissionState>;
  requestPermission?(options: { mode: 'readwrite' }): Promise<PermissionState>;
}
interface WorkspaceFile {
  path: string;
  name: string;
  ext: string;
  size?: number;
  metadataOnly?: boolean;
  loadBytes(signal?: AbortSignal): Promise<Uint8Array>;
  fileHandle: ViewerFileHandle | null;
}
interface TabRecord {
  id: string;
  epoch: number;
  path: string;
  name: string;
  ext: string;
  kind: string;
  editable: boolean;
  isEditing: boolean;
  isDirty: boolean;
  isSaving: boolean;
  isReloading?: boolean;
  justSaved: boolean;
  savedText: string;
  draftText: string;
  eol: string;
  hadBom: boolean;
  currentByteLength: number;
  byteLengthText?: string;
  previewText?: string;
  tabularStatsText?: string;
  panelEl: HTMLElement;
  semanticBannerEl: HTMLElement;
  bodyEl: HTMLElement;
  headerEl: HTMLElement | null;
  renderedWrapEl: HTMLElement | null;
  editorWrapEl: HTMLElement | null;
  textareaEl: HTMLTextAreaElement | null;
  headings: HTMLElement[];
  blobUrls: Map<string, string>;
  scrollTop: number;
  lastActiveTick: number;
  mirrorTimer: number | null;
  disposed: boolean;
  pendingOpen?: boolean;
  openGeneration?: number;
  openMode?: string;
  selectionGeneration?: number;
  workspaceSignal?: AbortSignal;
  deferImageLoading?: boolean;
  pendingImageLoads?: (() => void | Promise<void>)[];
  editableHeadingCache?: { text: string; headings: { text: string; level: number; offset: number }[] } | null;
  savedBytes?: Uint8Array;
  encoding?: string;
  mixedEol?: boolean;
  canSave?: boolean;
  csvShowingSource?: boolean;
  renderSeq?: number;
  renderController?: AbortController;
  reloadController?: AbortController;
  imageBytes?: number;
  sourceLineCount?: number;
  tabularStats?: { rowCount: number; colCount: number } | null;
  previewSuppressed?: boolean;
  previewBudgetFallback?: boolean;
  _savedBadgeTimer?: number;
}
